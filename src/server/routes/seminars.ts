import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { getDhakaYear, nextSequenceFromCodes } from '../../shared/date.ts';
import { bdPhoneRegex, normalizeBdPhone, seminarCreateSchema, seminarRegistrationSchema } from '../../shared/validation.ts';

const router = Router();

const leadUpdateSchema = z.object({
  attendanceStatus: z.enum(['Registered', 'Attended', 'Absent']).optional(),
  leadStatus: z
    .enum([
      'New Lead',
      'Contacted',
      'Follow-up Required',
      'Consultation Booked',
      'Converted to Patient',
      'Not Interested',
    ])
    .optional(),
  followUpDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  followUpNotes: z.string().max(500).optional(),
  assignedStaffId: z.string().nullable().optional(),
  activityNote: z.string().max(400).optional(),
  fullName: z.string().trim().min(2, 'Full name is required').max(140).optional(),
  phone: z.string().trim().regex(bdPhoneRegex, 'Enter a valid Bangladesh phone (e.g., 017XXXXXXXX)').optional(),
  age: z.coerce.number().int().min(12, 'Minimum age 12').max(115, 'Maximum age 115').optional(),
  gender: z.enum(['Male', 'Female', 'Other', 'Not Collected']).optional(),
  areaThana: z.string().trim().min(2, 'Area/Thana is required').max(100).optional(),
  reportedHeartCondition: z.string().trim().max(300).optional(),
});

const convertLeadSchema = z.object({
  address: z.string().trim().min(3, 'Patient address is required').max(300),
  emergencyContact: z.string().trim().min(5, 'Emergency contact is required').max(140),
  assignedDoctorId: z.string().nullable().optional(),
  gender: z.enum(['Male', 'Female', 'Other']).optional(),
  medicalHistory: z.string().max(1500).optional(),
});

router.get('/', requireAuth, requirePermission('seminars.view', 'Seminars'), async (_req, res) => {
  try {
    const repo = getRepository();
    const data = await repo.withTransaction(async (tx) => {
      const [seminars, registrations, activities, staff] = await Promise.all([
        tx.listSeminars(),
        tx.listSeminarRegistrations(),
        tx.listLeadActivities(),
        tx.listStaff(),
      ]);

      const seminarSummary = seminars.map((sem) => {
        const regs = registrations.filter((r) => r.seminarId === sem.id);
        return {
          ...sem,
          totalRegistrations: regs.length,
          attendedCount: regs.filter((r) => r.attendanceStatus === 'Attended').length,
          convertedCount: regs.filter((r) => r.leadStatus === 'Converted to Patient').length,
        };
      });

      return { seminars: seminarSummary, registrations, activities, staff };
    });
    res.json(data);
  } catch (err) {
    console.error('Seminars fetch error:', err);
    res.status(500).json({ error: 'Unable to load seminars and leads.' });
  }
});

router.post('/', requireAuth, requirePermission('seminars.manage', 'Seminars'), async (req: AuthenticatedRequest, res) => {
  const parsed = seminarCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid seminar input' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const created = await repo.withTransaction(async (tx) => {
      const existing = await tx.listSeminars();
      const seq = nextSequenceFromCodes(existing.map((s) => s.seminarCode));
      const seminar = {
        id: `sem-${crypto.randomUUID().slice(0, 8)}`,
        seminarCode: `SEM-${getDhakaYear()}-${String(seq).padStart(2, '0')}`,
        ...parsed.data,
        createdBy: actor.name,
        createdAt: new Date().toISOString(),
      };
      await tx.insertSeminar(seminar);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'SEMINAR_CREATE',
          module: 'Seminars',
          recordType: 'Seminar',
          recordId: seminar.id,
          description: `Created seminar "${seminar.title}" (${seminar.seminarCode}).`,
          newValues: { title: seminar.title, date: seminar.date, venue: seminar.venue },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return seminar;
    });
    res.status(201).json({ seminar: created });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create seminar.' });
  }
});

router.patch('/:id', requireAuth, requirePermission('seminars.manage', 'Seminars'), async (req: AuthenticatedRequest, res) => {
  const parsed = seminarCreateSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid seminar update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findSeminarById(String(req.params.id));
      if (!existing) throw new Error('Seminar not found.');
      const next = {
        ...existing,
        ...parsed.data,
      };
      await tx.updateSeminar(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'SEMINAR_UPDATE',
          module: 'Seminars',
          recordType: 'Seminar',
          recordId: existing.id,
          description: `Updated seminar ${existing.seminarCode} (status: ${existing.status} -> ${next.status}).`,
          previousValues: { status: existing.status, date: existing.date, venue: existing.venue },
          newValues: { status: next.status, date: next.date, venue: next.venue },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ seminar: updated });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Unable to update seminar.' });
  }
});

router.post(
  '/registrations',
  requireAuth,
  requirePermission('seminars.manage', 'Seminars'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = seminarRegistrationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid registration data' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const created = await repo.withTransaction(async (tx) => {
        const seminar = await tx.findSeminarById(parsed.data.seminarId);
        if (!seminar) throw new Error('Selected seminar does not exist.');

        const normalizedPhone = normalizeBdPhone(parsed.data.phone);
        const allRegs = await tx.listSeminarRegistrations();
        const duplicate = allRegs.find(
          (r) => r.seminarId === parsed.data.seminarId && normalizeBdPhone(r.phone) === normalizedPhone,
        );
        if (duplicate) {
          throw new Error(`Phone ${normalizedPhone} is already registered for ${seminar.title}.`);
        }

        const staffMember = parsed.data.assignedStaffId
          ? await tx.findStaffById(parsed.data.assignedStaffId)
          : null;

        const regSeq = nextSequenceFromCodes(
          allRegs.map((r) => r.registrationCode),
          201,
        );
        const reg = {
          id: `reg-${crypto.randomUUID().slice(0, 8)}`,
          registrationCode: `SEM-REG-${regSeq}`,
          seminarId: parsed.data.seminarId,
          fullName: parsed.data.fullName,
          phone: normalizedPhone,
          age: parsed.data.age,
          gender: parsed.data.gender,
          areaThana: parsed.data.areaThana,
          reportedHeartCondition: parsed.data.reportedHeartCondition,
          attendanceStatus: parsed.data.attendanceStatus,
          registrationSource: parsed.data.registrationSource,
          leadStatus: parsed.data.leadStatus,
          followUpDate: parsed.data.followUpDate ?? null,
          followUpNotes: parsed.data.followUpNotes,
          assignedStaffId: staffMember?.id ?? null,
          assignedStaffName: staffMember?.name ?? null,
          convertedPatientId: null,
          convertedAt: null,
          convertedBy: null,
          createdAt: new Date().toISOString(),
        };

        await tx.insertSeminarRegistration(reg);
        await tx.insertLeadActivity({
          id: `act-${crypto.randomUUID().slice(0, 8)}`,
          registrationId: reg.id,
          action: 'Lead Registered',
          notes: `Registered for ${seminar.title}`,
          staffId: actor.id,
          staffName: actor.name,
          createdAt: new Date().toISOString(),
        });
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'SEMINAR_LEAD_CREATE',
            module: 'Seminars',
            recordType: 'SeminarRegistration',
            recordId: reg.id,
            description: `Registered attendee ${reg.fullName} (${reg.registrationCode}) for ${seminar.seminarCode}.`,
            newValues: { fullName: reg.fullName, phone: reg.phone, leadStatus: reg.leadStatus },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return reg;
      });
      res.status(201).json({ registration: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to register attendee.' });
    }
  },
);

router.patch(
  '/registrations/:id',
  requireAuth,
  requirePermission('seminars.manage', 'Seminars'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = leadUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid lead update' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const updated = await repo.withTransaction(async (tx) => {
        const reg = await tx.findSeminarRegistrationById(String(req.params.id));
        if (!reg) throw new Error('Lead registration not found.');
        if (reg.convertedPatientId && parsed.data.leadStatus && parsed.data.leadStatus !== 'Converted to Patient') {
          throw new Error('Converted leads cannot revert status once linked to a patient.');
        }

        const hasDemographicChange =
          parsed.data.fullName !== undefined ||
          parsed.data.phone !== undefined ||
          parsed.data.age !== undefined ||
          parsed.data.gender !== undefined ||
          parsed.data.areaThana !== undefined ||
          parsed.data.reportedHeartCondition !== undefined;
        if (reg.convertedPatientId && hasDemographicChange) {
          throw new Error('Demographic details cannot be edited on a converted lead; update the Patient Profile instead.');
        }

        const nextPhone = parsed.data.phone !== undefined ? normalizeBdPhone(parsed.data.phone) : reg.phone;
        if (parsed.data.phone !== undefined) {
          const allRegs = await tx.listSeminarRegistrations();
          const dupPhone = allRegs.find(
            (r) =>
              r.id !== reg.id &&
              r.seminarId === reg.seminarId &&
              normalizeBdPhone(r.phone) === nextPhone,
          );
          if (dupPhone) {
            throw new Error(`Phone ${nextPhone} is already registered for this seminar.`);
          }
        }

        const staffMember =
          parsed.data.assignedStaffId !== undefined
            ? parsed.data.assignedStaffId
              ? await tx.findStaffById(parsed.data.assignedStaffId)
              : null
            : null;

        const next = {
          ...reg,
          fullName: parsed.data.fullName ?? reg.fullName,
          phone: nextPhone,
          age: parsed.data.age ?? reg.age,
          gender: parsed.data.gender ?? reg.gender,
          areaThana: parsed.data.areaThana ?? reg.areaThana,
          reportedHeartCondition: parsed.data.reportedHeartCondition ?? reg.reportedHeartCondition,
          attendanceStatus: parsed.data.attendanceStatus ?? reg.attendanceStatus,
          leadStatus: parsed.data.leadStatus ?? reg.leadStatus,
          followUpDate:
            parsed.data.followUpDate !== undefined ? parsed.data.followUpDate : reg.followUpDate,
          followUpNotes:
            parsed.data.followUpNotes !== undefined ? parsed.data.followUpNotes : reg.followUpNotes,
          assignedStaffId:
            parsed.data.assignedStaffId !== undefined
              ? (staffMember?.id ?? null)
              : reg.assignedStaffId,
          assignedStaffName:
            parsed.data.assignedStaffId !== undefined
              ? (staffMember?.name ?? null)
              : reg.assignedStaffName,
        };

        await tx.updateSeminarRegistration(next);
        await tx.insertLeadActivity({
          id: `act-${crypto.randomUUID().slice(0, 8)}`,
          registrationId: reg.id,
          action: parsed.data.leadStatus ? `Status -> ${parsed.data.leadStatus}` : 'Follow-up Updated',
          notes: parsed.data.activityNote || next.followUpNotes || 'Updated lead tracking details',
          staffId: actor.id,
          staffName: actor.name,
          createdAt: new Date().toISOString(),
        });
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'LEAD_UPDATE',
            module: 'Seminars',
            recordType: 'SeminarRegistration',
            recordId: reg.id,
            description: `Updated seminar lead ${reg.fullName} (${reg.registrationCode}).`,
            previousValues: { leadStatus: reg.leadStatus, attendanceStatus: reg.attendanceStatus },
            newValues: { leadStatus: next.leadStatus, attendanceStatus: next.attendanceStatus },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return next;
      });
      res.json({ registration: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update lead.' });
    }
  },
);

router.post(
  '/registrations/:id/convert',
  requireAuth,
  requirePermission('leads.convert', 'Seminars'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = convertLeadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid conversion details' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;

    try {
      const result = await repo.withTransaction(async (tx) => {
        const reg = await tx.findSeminarRegistrationById(String(req.params.id));
        if (!reg) throw new Error('Seminar registration not found.');
        if (reg.convertedPatientId || reg.leadStatus === 'Converted to Patient') {
          throw new Error('This lead has already been converted to a patient record.');
        }

        const normalizedPhone = normalizeBdPhone(reg.phone);
        await tx.acquirePatientPhoneLock(normalizedPhone);
        const existingPatients = await tx.listPatients();
        const duplicatePhone = existingPatients.find((p) => normalizeBdPhone(p.phone) === normalizedPhone);
        if (duplicatePhone) {
          throw new Error(
            `Duplicate patient prevented: ${duplicatePhone.fullName} (${duplicatePhone.patientCode}) already uses phone ${normalizedPhone}.`,
          );
        }

        const settings = await tx.getSettings();
        const reqDocId = parsed.data.assignedDoctorId ?? null;
        const docRecord = reqDocId
          ? ((await tx.findDoctorById(reqDocId)) ?? (await tx.findDoctorByLegacyStaffId(reqDocId)))
          : null;
        const staffDoctor = reqDocId
          ? await tx.findStaffById(docRecord?.legacyStaffId ?? docRecord?.staffProfileId ?? reqDocId)
          : null;
        const today = getDhakaTodayIso(0);
        const now = new Date().toISOString();

        const patSeq = nextSequenceFromCodes(
          existingPatients.map((p) => p.patientCode),
          1001,
        );
        const patient = {
          id: `pat-${crypto.randomUUID().slice(0, 8)}`,
          patientCode: `${settings.patientIdPrefix}-${patSeq}`,
          fullName: reg.fullName,
          phone: normalizedPhone,
          dateOfBirth: null,
          age: reg.age,
          gender:
            parsed.data.gender ??
            (reg.gender === 'Male' || reg.gender === 'Female' || reg.gender === 'Other'
              ? reg.gender
              : 'Male'),
          address: parsed.data.address,
          areaThana: reg.areaThana,
          emergencyContact: parsed.data.emergencyContact,
          registrationDate: today,
          registrationSource: 'Seminar',
          referralSource: `Seminar (${reg.registrationCode})`,
          assignedDoctorId: staffDoctor?.id ?? docRecord?.legacyStaffId ?? null,
          assignedDoctorRecordId: docRecord?.id ?? null,
          assignedDoctorName: docRecord?.name ?? staffDoctor?.name ?? null,
          firstConsultationDate: null,
          medicalHistory: parsed.data.medicalHistory ?? reg.reportedHeartCondition,
          existingConditions: reg.reportedHeartCondition,
          currentMedications: '',
          allergies: 'None reported',
          clinicalNotes: `Converted from seminar registration ${reg.registrationCode}.`,
          status: 'Active' as const,
          sourceLeadId: reg.id,
          createdAt: now,
          updatedAt: now,
        };

        await tx.insertPatient(patient);

        const updatedReg = {
          ...reg,
          attendanceStatus: 'Attended' as const,
          leadStatus: 'Converted to Patient' as const,
          convertedPatientId: patient.id,
          convertedAt: now,
          convertedBy: actor.name,
        };
        await tx.updateSeminarRegistration(updatedReg);

        await tx.insertLeadActivity({
          id: `act-${crypto.randomUUID().slice(0, 8)}`,
          registrationId: reg.id,
          action: 'Converted to Patient',
          notes: `Linked to Patient ${patient.patientCode}`,
          staffId: actor.id,
          staffName: actor.name,
          createdAt: now,
        });

        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'LEAD_CONVERT_TO_PATIENT',
            module: 'Seminars',
            recordType: 'Patient',
            recordId: patient.id,
            description: `Converted lead ${reg.registrationCode} (${reg.fullName}) to patient ${patient.patientCode}.`,
            previousValues: { leadStatus: reg.leadStatus, convertedPatientId: null },
            newValues: { leadStatus: 'Converted to Patient', convertedPatientId: patient.id },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );

        return { patient, registration: updatedReg };
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to convert lead.' });
    }
  },
);

export default router;
