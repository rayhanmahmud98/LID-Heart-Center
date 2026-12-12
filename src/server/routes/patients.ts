import crypto from 'node:crypto';
import { Router } from 'express';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import { calculateRemainingBalancePaisa } from '../../shared/money.ts';
import { normalizeBdPhone, patientCreateSchema } from '../../shared/validation.ts';

class ConflictError extends Error {}

const router = Router();

router.get('/', requireAuth, requirePermission('patients.view', 'Patients'), async (req, res) => {
  try {
    const search = String(req.query.q ?? '').trim().toLowerCase();
    const statusFilter = String(req.query.status ?? '').trim();
    const repo = getRepository();

    const data = await repo.withTransaction(async (tx) => {
      const [patients, treatments, payments, refunds, staff] = await Promise.all([
        tx.listPatients(),
        tx.listTreatments(),
        tx.listPayments(),
        tx.listRefunds(),
        tx.listStaff(),
      ]);

      const doctors = staff.filter((s) => s.department.toLowerCase().includes('cardiology') || s.designation.toLowerCase().includes('doctor') || s.designation.toLowerCase().includes('cardiologist'));

      const enriched = patients
        .filter((p) => {
          if (statusFilter && statusFilter !== 'ALL' && p.status !== statusFilter) return false;
          if (!search) return true;
          return (
            p.patientCode.toLowerCase().includes(search) ||
            p.fullName.toLowerCase().includes(search) ||
            p.phone.toLowerCase().includes(search) ||
            p.areaThana.toLowerCase().includes(search)
          );
        })
        .map((p) => {
          const patTreatments = treatments.filter((t) => t.patientId === p.id);
          const activeTrt = patTreatments[0] ?? null;
          const verifiedPaidPaisa = payments
            .filter((pay) => pay.patientId === p.id && pay.verificationStatus === 'Verified')
            .reduce((acc, pay) => acc + pay.amountPaisa, 0);
          const verifiedRefundsPaisa = refunds
            .filter((r) => r.patientId === p.id && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          const totalNetPackagePaisa = patTreatments.reduce((acc, t) => acc + t.netPackagePaisa, 0);
          const remainingBalancePaisa = calculateRemainingBalancePaisa({
            netPackagePaisa: totalNetPackagePaisa,
            verifiedPaymentsPaisa: verifiedPaidPaisa,
            verifiedRefundsPaisa,
          });

          return {
            ...p,
            activeTreatment: activeTrt,
            verifiedPaidPaisa,
            remainingBalancePaisa,
          };
        });

      return { patients: enriched, doctors };
    });

    res.json(data);
  } catch (err) {
    console.error('Patients list error:', err);
    res.status(500).json({ error: 'Unable to load patients.' });
  }
});

router.get('/:id/profile', requireAuth, requirePermission('patients.view', 'Patients'), async (req, res) => {
  try {
    const repo = getRepository();
    const id = String(req.params.id);
    const profile = await repo.withTransaction(async (tx) => {
      const patient = await tx.findPatientById(id);
      if (!patient) return null;

      const [treatments, sessions, appointments, payments, installments, refunds, auditLogs, sourceLead, staff] =
        await Promise.all([
          tx.listTreatments(),
          tx.listSessions(),
          tx.listAppointments(),
          tx.listPayments(),
          tx.listInstallments(),
          tx.listRefunds(),
          tx.listAuditLogs(),
          patient.sourceLeadId ? tx.findSeminarRegistrationById(patient.sourceLeadId) : Promise.resolve(null),
          tx.listStaff(),
        ]);

      const doctors = staff.filter(
        (s) =>
          s.department.toLowerCase().includes('cardiology') ||
          s.designation.toLowerCase().includes('doctor') ||
          s.designation.toLowerCase().includes('cardiologist'),
      );

      const patTreatments = treatments.filter((t) => t.patientId === id);
      const patSessions = sessions.filter((s) => s.patientId === id);
      const patAppointments = appointments.filter((a) => a.patientId === id);
      const patPayments = payments.filter((p) => p.patientId === id);
      const patInstallments = installments.filter((i) => i.patientId === id);
      const patRefunds = refunds.filter((r) => r.patientId === id);

      const netPackageTotalPaisa = patTreatments.reduce((acc, t) => acc + t.netPackagePaisa, 0);
      const verifiedPaymentsTotalPaisa = patPayments
        .filter((p) => p.verificationStatus === 'Verified')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const pendingPaymentsTotalPaisa = patPayments
        .filter((p) => p.verificationStatus === 'Pending Verification')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const verifiedRefundsTotalPaisa = patRefunds
        .filter((r) => r.verificationStatus === 'Verified')
        .reduce((acc, r) => acc + r.amountPaisa, 0);
      const remainingBalancePaisa = calculateRemainingBalancePaisa({
        netPackagePaisa: netPackageTotalPaisa,
        verifiedPaymentsPaisa: verifiedPaymentsTotalPaisa,
        verifiedRefundsPaisa: verifiedRefundsTotalPaisa,
      });

      const relatedIds = new Set([
        id,
        ...patTreatments.map((t) => t.id),
        ...patPayments.map((p) => p.id),
        ...patSessions.map((s) => s.id),
        ...patAppointments.map((a) => a.id),
        ...patRefunds.map((r) => r.id),
        ...patInstallments.map((i) => i.id),
      ]);
      const activityHistory = auditLogs.filter((l) => relatedIds.has(l.recordId)).slice(0, 50);

      return {
        patient,
        sourceLead,
        doctors,
        treatments: patTreatments,
        sessions: patSessions,
        appointments: patAppointments,
        payments: patPayments,
        installments: patInstallments,
        refunds: patRefunds,
        financialSummary: {
          netPackageTotalPaisa,
          verifiedPaymentsTotalPaisa,
          pendingPaymentsTotalPaisa,
          verifiedRefundsTotalPaisa,
          remainingBalancePaisa,
        },
        activityHistory,
      };
    });

    if (!profile) {
      res.status(404).json({ error: 'Patient not found.' });
      return;
    }
    res.json(profile);
  } catch (err) {
    console.error('Patient profile error:', err);
    res.status(500).json({ error: 'Unable to load patient profile.' });
  }
});

router.post('/', requireAuth, requirePermission('patients.manage', 'Patients'), async (req: AuthenticatedRequest, res) => {
  const parsed = patientCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid patient data' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const patient = await repo.withTransaction(async (tx) => {
      const normalizedPhone = normalizeBdPhone(parsed.data.phone);
      await tx.acquirePatientPhoneLock(normalizedPhone);
      const existing = await tx.listPatients();
      const dup = existing.find((p) => normalizeBdPhone(p.phone) === normalizedPhone);
      if (dup) {
        throw new ConflictError(
          `A patient (${dup.fullName}, ${dup.patientCode}) already exists with phone ${normalizedPhone}.`,
        );
      }

      const settings = await tx.getSettings();
      const doctor = parsed.data.assignedDoctorId
        ? await tx.findStaffById(parsed.data.assignedDoctorId)
        : null;
      const now = new Date().toISOString();

      const patSeq = nextSequenceFromCodes(
        existing.map((p) => p.patientCode),
        1001,
      );

      const nextPatient = {
        id: `pat-${crypto.randomUUID().slice(0, 8)}`,
        patientCode: `${settings.patientIdPrefix}-${patSeq}`,
        fullName: parsed.data.fullName,
        phone: normalizedPhone,
        dateOfBirth: parsed.data.dateOfBirth ?? null,
        age: parsed.data.age,
        gender: parsed.data.gender,
        address: parsed.data.address,
        areaThana: parsed.data.areaThana,
        emergencyContact: parsed.data.emergencyContact,
        registrationDate: parsed.data.registrationDate,
        registrationSource: parsed.data.registrationSource,
        referralSource: parsed.data.referralSource,
        assignedDoctorId: doctor?.id ?? null,
        assignedDoctorName: doctor?.name ?? null,
        medicalHistory: parsed.data.medicalHistory,
        existingConditions: parsed.data.existingConditions,
        currentMedications: parsed.data.currentMedications,
        allergies: parsed.data.allergies,
        clinicalNotes: parsed.data.clinicalNotes,
        status: parsed.data.status,
        sourceLeadId: null,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertPatient(nextPatient);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'PATIENT_CREATE',
          module: 'Patients',
          recordType: 'Patient',
          recordId: nextPatient.id,
          description: `Registered patient ${nextPatient.fullName} (${nextPatient.patientCode}).`,
          newValues: { patientCode: nextPatient.patientCode, fullName: nextPatient.fullName, phone: nextPatient.phone },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return nextPatient;
    });
    res.status(201).json({ patient });
  } catch (err) {
    res
      .status(err instanceof ConflictError ? 409 : 400)
      .json({ error: err instanceof Error ? err.message : 'Unable to register patient.' });
  }
});

router.patch('/:id', requireAuth, requirePermission('patients.manage', 'Patients'), async (req: AuthenticatedRequest, res) => {
  const parsed = patientCreateSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid patient update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findPatientById(String(req.params.id));
      if (!existing) throw new Error('Patient not found.');

      if (parsed.data.status === 'Archived' && !actor.permissions.includes('patients.archive') && !actor.isMainAdmin) {
        throw new Error('Forbidden: You do not have permission to archive patient records.');
      }

      let nextPhone = existing.phone;
      if (parsed.data.phone !== undefined) {
        nextPhone = normalizeBdPhone(parsed.data.phone);
        await tx.acquirePatientPhoneLock(nextPhone);
        const allPatients = await tx.listPatients();
        const dup = allPatients.find(
          (p) => p.id !== existing.id && normalizeBdPhone(p.phone) === nextPhone,
        );
        if (dup) {
          throw new ConflictError(
            `Another patient (${dup.fullName}, ${dup.patientCode}) already uses phone ${nextPhone}.`,
          );
        }
      }

      const doctor =
        parsed.data.assignedDoctorId !== undefined
          ? parsed.data.assignedDoctorId
            ? await tx.findStaffById(parsed.data.assignedDoctorId)
            : null
          : undefined;

      const next = {
        ...existing,
        ...parsed.data,
        phone: nextPhone,
        assignedDoctorId: doctor !== undefined ? (doctor?.id ?? null) : existing.assignedDoctorId,
        assignedDoctorName: doctor !== undefined ? (doctor?.name ?? null) : existing.assignedDoctorName,
        updatedAt: new Date().toISOString(),
      };

      await tx.updatePatient(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: parsed.data.status === 'Archived' ? 'PATIENT_ARCHIVE' : 'PATIENT_UPDATE',
          module: 'Patients',
          recordType: 'Patient',
          recordId: existing.id,
          description: `Updated patient record ${existing.patientCode} (${next.fullName}).`,
          previousValues: {
            status: existing.status,
            phone: existing.phone,
            assignedDoctorId: existing.assignedDoctorId,
            clinicalNotes: existing.clinicalNotes,
          },
          newValues: {
            status: next.status,
            phone: next.phone,
            assignedDoctorId: next.assignedDoctorId,
            clinicalNotes: next.clinicalNotes,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ patient: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to update patient.';
    const status =
      err instanceof ConflictError
        ? 409
        : msg.startsWith('Forbidden')
          ? 403
          : msg === 'Patient not found.'
            ? 404
            : 400;
    res.status(status).json({ error: msg });
  }
});

export default router;
