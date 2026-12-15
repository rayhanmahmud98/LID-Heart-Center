import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import {
  getExpectedEecpSessionDurationMinutes,
  getTreatmentProtocolVersion,
} from '../../shared/eecpRules.ts';
import { hasPermission, isSuperAdmin } from '../../shared/rbac.ts';
import { validateAppointmentSlot } from '../../shared/scheduling.ts';
import {
  evaluateConsultationEntitlement,
  getPreservedConsultationFeeSnapshot,
} from '../../shared/serviceRules.ts';
import type {
  Appointment,
  AppointmentServiceType,
  Cabin,
  Doctor,
  EecpMachine,
  EecpTreatment,
  ServiceEnrollment,
  StaffProfile,
} from '../../shared/types.ts';
import { appointmentCreateSchema } from '../../shared/validation.ts';

const router = Router();

const appointmentUpdateSchema = z.object({
  status: z.enum(['Scheduled', 'Confirmed', 'In Progress', 'Completed', 'Cancelled', 'No Show']).optional(),
  appointmentType: z
    .enum(['EECP Session', 'Detox Session', 'Doctor Consultation', 'Diet Card Follow-up', 'Follow-up'])
    .optional(),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  durationMinutes: z.coerce.number().int().min(10).max(240).optional(),
  machineId: z.string().nullable().optional(),
  cabinId: z.string().nullable().optional(),
  staffId: z.string().nullable().optional(),
  doctorId: z.string().nullable().optional(),
  doctorRecordId: z.string().nullable().optional(),
  serviceEnrollmentId: z.string().nullable().optional(),
  sessionNumber: z.coerce.number().int().min(1).max(36).nullable().optional(),
  feeWaived: z.boolean().optional(),
  feeWaiverReason: z.string().trim().max(400).optional(),
  notes: z.string().max(600).optional(),
});

function mapAppointmentServiceType(
  appointmentType: Appointment['appointmentType'],
  explicit?: AppointmentServiceType | null,
): AppointmentServiceType {
  if (explicit) return explicit;
  switch (appointmentType) {
    case 'EECP Session':
      return 'EECP';
    case 'Detox Session':
      return 'DETOX';
    case 'Doctor Consultation':
      return 'CONSULTATION';
    case 'Diet Card Follow-up':
    case 'Follow-up':
    default:
      return 'DIET_CARD';
  }
}

router.get('/', requireAuth, requirePermission('appointments.view', 'Appointments'), async (req, res) => {
  try {
    const dateFilter = String(req.query.date ?? '').trim();
    const typeFilter = String(req.query.appointmentType ?? '').trim();
    const patientFilter = String(req.query.patientId ?? '').trim();
    const repo = getRepository();

    const data = await repo.withTransaction(async (tx) => {
      const [
        appointments,
        machines,
        cabins,
        patients,
        treatments,
        serviceEnrollments,
        staff,
        doctorsCatalog,
        settings,
      ] = await Promise.all([
        tx.listAppointments(),
        tx.listMachines(),
        tx.listCabins(),
        tx.listPatients(),
        tx.listTreatments(),
        tx.listServiceEnrollments(),
        tx.listStaff(),
        tx.listDoctors(),
        tx.getSettings(),
      ]);

      const filtered = appointments.filter((a) => {
        if (dateFilter && a.appointmentDate !== dateFilter) return false;
        if (typeFilter && typeFilter !== 'ALL' && a.appointmentType !== typeFilter) return false;
        if (patientFilter && a.patientId !== patientFilter) return false;
        return true;
      });

      return {
        appointments: filtered,
        machines,
        cabins,
        patients: patients.filter((p) => p.status !== 'Archived'),
        treatments,
        serviceEnrollments,
        staff,
        doctorsCatalog,
        operatingHours: {
          start: settings.operatingHoursStart,
          end: settings.operatingHoursEnd,
          defaultDuration: settings.appointmentDurationMinutes,
        },
      };
    });

    res.json(data);
  } catch (err) {
    console.error('Appointments list error:', err);
    res.status(500).json({ error: 'Unable to load appointments.' });
  }
});

router.post('/', requireAuth, requirePermission('appointments.create', 'Appointments'), async (req: AuthenticatedRequest, res) => {
  const parsed = appointmentCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid appointment input' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  if (parsed.data.appointmentType === 'EECP Session' && !parsed.data.machineId) {
    res.status(400).json({ error: 'Machine/Bed is required for EECP Session appointments.' });
    return;
  }

  if (parsed.data.feeWaived) {
    if (parsed.data.appointmentType !== 'Doctor Consultation') {
      res.status(400).json({ error: 'Consultation fee waiver applies only to Doctor Consultation appointments.' });
      return;
    }
    const canWaive =
      isSuperAdmin(actor) ||
      hasPermission(actor, 'payments.verify') ||
      hasPermission(actor, 'doctors.fees.manage');
    if (!canWaive) {
      await repo.appendAuditLog(
        buildAuditLog({
          user: actor,
          action: 'ACCESS_DENIED',
          module: 'Appointments',
          recordType: 'ConsultationFeeWaiver',
          recordId: parsed.data.patientId,
          description: `Unauthorized consultation fee waiver attempt by ${actor.name} (${actor.role}).`,
          success: false,
          reason: 'Consultation fee waiver requires payment verification or fee management authority.',
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({
        error: 'Forbidden: Waiving a doctor consultation renewal fee requires verification or fee management permission.',
      });
      return;
    }
    if (!parsed.data.feeWaiverReason || parsed.data.feeWaiverReason.trim().length < 5) {
      res.status(400).json({ error: 'A fee waiver reason (minimum 5 characters) is required.' });
      return;
    }
  }

  try {
    const appointment = await repo.withTransaction(async (tx) => {
      await tx.acquireAppointmentDateLock(parsed.data.appointmentDate);
      const [patient, settings, existingAppointments] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.getSettings(),
        tx.listAppointments(),
      ]);

      if (!patient) throw new Error('Patient not found.');
      if (patient.status === 'Archived') {
        throw new Error('Cannot book an appointment for an Archived patient.');
      }

      let machine: EecpMachine | null = null;
      if (parsed.data.machineId) {
        machine = await tx.findMachineById(parsed.data.machineId);
        if (!machine) throw new Error('Machine/Bed not found.');
        if (machine.status === 'Maintenance' || machine.status === 'Inactive') {
          throw new Error(`${machine.name} is currently ${machine.status} and cannot be booked.`);
        }
      }
      if (parsed.data.appointmentType === 'EECP Session' && !machine) {
        throw new Error('Machine/Bed is required for EECP Session appointments.');
      }

      let cabin: Cabin | null = null;
      if (parsed.data.cabinId) {
        cabin = await tx.findCabinById(parsed.data.cabinId);
        if (!cabin) throw new Error('Selected cabin not found.');
        if (cabin.status === 'Maintenance' || cabin.status === 'Inactive') {
          throw new Error(`Cabin ${cabin.cabinNumber} is currently ${cabin.status} and cannot be booked.`);
        }
      } else if (machine?.cabinId) {
        const machineCabin = await tx.findCabinById(machine.cabinId);
        if (machineCabin) {
          if (machineCabin.status === 'Maintenance' || machineCabin.status === 'Inactive') {
            throw new Error(
              `Cabin ${machineCabin.cabinNumber} linked to ${machine.name} is currently ${machineCabin.status}.`,
            );
          }
          cabin = machineCabin;
        }
      }

      let treatment: EecpTreatment | null = null;
      if (parsed.data.treatmentId) {
        treatment = await tx.findTreatmentById(parsed.data.treatmentId);
      }

      let enrollment: ServiceEnrollment | null = null;
      if (parsed.data.serviceEnrollmentId) {
        enrollment = await tx.findServiceEnrollmentById(parsed.data.serviceEnrollmentId);
      } else if (treatment) {
        enrollment = await tx.findServiceEnrollmentById(treatment.serviceEnrollmentId ?? treatment.id);
      }

      const staffMember: StaffProfile | null = parsed.data.staffId
        ? await tx.findStaffById(parsed.data.staffId)
        : null;

      let doctorRecord: Doctor | null = null;
      let staffDoctor: StaffProfile | null = null;
      const requestedDoctorRecordId = parsed.data.doctorRecordId ?? null;
      const requestedDoctorId = parsed.data.doctorId ?? null;

      if (requestedDoctorRecordId) {
        doctorRecord = await tx.findDoctorById(requestedDoctorRecordId);
      }
      if (!doctorRecord && requestedDoctorId) {
        doctorRecord =
          (await tx.findDoctorById(requestedDoctorId)) ??
          (await tx.findDoctorByLegacyStaffId(requestedDoctorId));
      }
      const staffLookupId =
        doctorRecord?.legacyStaffId ?? doctorRecord?.staffProfileId ?? requestedDoctorId;
      if (staffLookupId) {
        staffDoctor = await tx.findStaffById(staffLookupId);
      }
      if (doctorRecord && doctorRecord.status === 'Inactive') {
        throw new Error(`Dr./Clinician ${doctorRecord.name} is currently Inactive.`);
      }

      // Compute appointment duration dynamically if omitted
      let durationMinutes = parsed.data.durationMinutes;
      if (!durationMinutes) {
        if (parsed.data.appointmentType === 'EECP Session') {
          const protocolVersion = getTreatmentProtocolVersion(treatment);
          const sessionNumber =
            parsed.data.sessionNumber ?? (treatment ? treatment.completedSessionsCount + 1 : 1);
          durationMinutes = getExpectedEecpSessionDurationMinutes(sessionNumber, protocolVersion);
        } else if (parsed.data.appointmentType === 'Detox Session') {
          durationMinutes = 45;
        } else {
          durationMinutes = settings.appointmentDurationMinutes || 30;
        }
      }

      const { endTime } = validateAppointmentSlot({
        candidate: {
          patientId: patient.id,
          machineId: machine?.id ?? null,
          cabinId: cabin?.id ?? null,
          staffId: staffMember?.id ?? null,
          doctorId: staffDoctor?.id ?? null,
          doctorRecordId: doctorRecord?.id ?? null,
          appointmentDate: parsed.data.appointmentDate,
          startTime: parsed.data.startTime,
          durationMinutes,
        },
        existingAppointments,
        settings,
      });

      const entitlement = evaluateConsultationEntitlement({
        appointmentType: parsed.data.appointmentType,
        appointmentDate: parsed.data.appointmentDate,
        patient,
        appointments: existingAppointments,
        doctor: doctorRecord,
      });

      const isWaived = Boolean(parsed.data.feeWaived);
      const waiverReason = isWaived ? parsed.data.feeWaiverReason!.trim() : '';
      const consultationFeePaisa = isWaived ? 0 : entitlement.consultationFeePaisa;
      const serviceType = mapAppointmentServiceType(
        parsed.data.appointmentType,
        parsed.data.serviceType,
      );

      const now = new Date().toISOString();
      const aptSeq = nextSequenceFromCodes(existingAppointments.map((a) => a.appointmentCode));
      const created: Appointment = {
        id: `apt-${crypto.randomUUID().slice(0, 8)}`,
        appointmentCode: `APT-${String(aptSeq).padStart(4, '0')}`,
        patientId: patient.id,
        patientName: patient.fullName,
        patientCode: patient.patientCode,
        treatmentId: treatment?.id ?? parsed.data.treatmentId ?? null,
        serviceEnrollmentId: enrollment?.id ?? parsed.data.serviceEnrollmentId ?? null,
        machineId: machine?.id ?? '',
        machineName: machine?.name ?? '',
        cabinId: cabin?.id ?? null,
        cabinNumber: cabin?.cabinNumber ?? null,
        staffId: staffMember?.id ?? null,
        staffName: staffMember?.name ?? null,
        doctorId: staffDoctor?.id ?? null,
        doctorRecordId: doctorRecord?.id ?? null,
        doctorName: doctorRecord?.name ?? staffDoctor?.name ?? null,
        appointmentDate: parsed.data.appointmentDate,
        startTime: parsed.data.startTime,
        endTime,
        durationMinutes,
        appointmentType: parsed.data.appointmentType,
        serviceType,
        sessionNumber: parsed.data.sessionNumber ?? null,
        feePolicyApplied: entitlement.feePolicyApplied,
        consultationFeePaisa,
        feeWaived: isWaived,
        feeWaiverReason: waiverReason,
        status: 'Scheduled',
        notes: parsed.data.notes,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertAppointment(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'APPOINTMENT_CREATE',
          module: 'Appointments',
          recordType: 'Appointment',
          recordId: created.id,
          description: `Scheduled ${created.appointmentCode} (${created.appointmentType}) for ${patient.fullName} (${created.appointmentDate} ${created.startTime}-${created.endTime}).`,
          newValues: {
            appointmentCode: created.appointmentCode,
            appointmentType: created.appointmentType,
            serviceType: created.serviceType,
            date: created.appointmentDate,
            time: `${created.startTime}-${created.endTime}`,
            machine: created.machineName || null,
            cabin: created.cabinNumber ?? null,
            feePolicyApplied: created.feePolicyApplied,
            consultationFeePaisa: created.consultationFeePaisa,
            feeWaived: created.feeWaived,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );

      if (isWaived) {
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'CONSULTATION_FEE_WAIVER',
            module: 'Appointments',
            recordType: 'Appointment',
            recordId: created.id,
            description: `Waived ৳${(entitlement.consultationFeePaisa / 100).toLocaleString('en-US')} renewal fee on ${created.appointmentCode}.`,
            previousValues: { consultationFeePaisa: entitlement.consultationFeePaisa },
            newValues: { consultationFeePaisa: 0, feeWaived: true, reason: waiverReason },
            success: true,
            reason: waiverReason,
            ipAddress: getClientIp(req),
          }),
        );
      }

      return created;
    });
    res.status(201).json({ appointment });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Scheduling conflict detected.' });
  }
});

router.patch('/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = appointmentUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid appointment update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  const isCancelling = parsed.data.status === 'Cancelled' || parsed.data.status === 'No Show';
  const requiredPerm = isCancelling ? 'appointments.cancel' : 'appointments.edit';
  if (!hasPermission(actor, requiredPerm)) {
    await repo.appendAuditLog(
      buildAuditLog({
        user: actor,
        action: 'ACCESS_DENIED',
        module: 'Appointments',
        recordType: 'Permission',
        recordId: requiredPerm,
        description: `Unauthorized attempt by ${actor.name} (${actor.role}) requiring ${requiredPerm} on PATCH /api/appointments/${String(req.params.id)}.`,
        success: false,
        reason: `Missing permission: ${requiredPerm}`,
        ipAddress: getClientIp(req),
      }),
    );
    res.status(403).json({
      error: `Access denied: your role (${actor.role}) does not have permission "${requiredPerm}".`,
    });
    return;
  }

  if (parsed.data.feeWaived) {
    const canWaive =
      isSuperAdmin(actor) ||
      hasPermission(actor, 'payments.verify') ||
      hasPermission(actor, 'doctors.fees.manage');
    if (!canWaive) {
      await repo.appendAuditLog(
        buildAuditLog({
          user: actor,
          action: 'ACCESS_DENIED',
          module: 'Appointments',
          recordType: 'ConsultationFeeWaiver',
          recordId: String(req.params.id),
          description: `Unauthorized consultation fee waiver attempt by ${actor.name} (${actor.role}).`,
          success: false,
          reason: 'Consultation fee waiver requires payment verification or fee management authority.',
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({
        error: 'Forbidden: Waiving a consultation renewal fee requires verification or fee management permission.',
      });
      return;
    }
    if (!parsed.data.feeWaiverReason || parsed.data.feeWaiverReason.trim().length < 5) {
      res.status(400).json({ error: 'A fee waiver reason (minimum 5 characters) is required.' });
      return;
    }
  }

  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findAppointmentById(String(req.params.id));
      if (!existing) throw new Error('Appointment not found.');

      const nextDate = parsed.data.appointmentDate ?? existing.appointmentDate;
      const datesToLock = Array.from(new Set([existing.appointmentDate, nextDate])).sort();
      for (const d of datesToLock) {
        await tx.acquireAppointmentDateLock(d);
      }

      const [settings, all, patient, payments] = await Promise.all([
        tx.getSettings(),
        tx.listAppointments(),
        tx.findPatientById(existing.patientId),
        tx.listPayments(),
      ]);

      const nextAppointmentType = parsed.data.appointmentType ?? existing.appointmentType;
      const nextStatus = parsed.data.status ?? existing.status;

      let nextMachine: EecpMachine | null = null;
      if (parsed.data.machineId !== undefined) {
        if (parsed.data.machineId) {
          nextMachine = await tx.findMachineById(parsed.data.machineId);
          if (!nextMachine) throw new Error('Machine/Bed not found.');
        }
      } else if (existing.machineId) {
        nextMachine = await tx.findMachineById(existing.machineId);
      }

      if (nextAppointmentType === 'EECP Session' && !nextMachine) {
        throw new Error('Machine/Bed is required for EECP Session appointments.');
      }
      if (
        !['Cancelled', 'No Show'].includes(nextStatus) &&
        nextMachine &&
        (nextMachine.status === 'Maintenance' || nextMachine.status === 'Inactive')
      ) {
        throw new Error(`${nextMachine.name} is currently ${nextMachine.status} and cannot be booked.`);
      }

      let nextCabin: Cabin | null = null;
      if (parsed.data.cabinId !== undefined) {
        if (parsed.data.cabinId) {
          nextCabin = await tx.findCabinById(parsed.data.cabinId);
          if (!nextCabin) throw new Error('Selected cabin not found.');
        }
      } else if (nextMachine?.cabinId && parsed.data.machineId) {
        nextCabin = await tx.findCabinById(nextMachine.cabinId);
      } else if (existing.cabinId) {
        nextCabin = await tx.findCabinById(existing.cabinId);
      }
      if (
        !['Cancelled', 'No Show'].includes(nextStatus) &&
        nextCabin &&
        (nextCabin.status === 'Maintenance' || nextCabin.status === 'Inactive')
      ) {
        throw new Error(`Cabin ${nextCabin.cabinNumber} is currently ${nextCabin.status} and cannot be booked.`);
      }

      const nextStaff =
        parsed.data.staffId !== undefined
          ? parsed.data.staffId
            ? await tx.findStaffById(parsed.data.staffId)
            : null
          : undefined;

      let nextDoctorRecordId = existing.doctorRecordId ?? null;
      let nextDoctorStaffId = existing.doctorId;
      let nextDoctorName = existing.doctorName;
      let resolvedDoctorRecord: Doctor | null = existing.doctorRecordId
        ? await tx.findDoctorById(existing.doctorRecordId)
        : null;

      if (parsed.data.doctorRecordId !== undefined || parsed.data.doctorId !== undefined) {
        const reqDocRecId = parsed.data.doctorRecordId ?? null;
        const reqStaffDocId = parsed.data.doctorId ?? null;
        if (reqDocRecId === null && reqStaffDocId === null) {
          resolvedDoctorRecord = null;
          nextDoctorRecordId = null;
          nextDoctorStaffId = null;
          nextDoctorName = null;
        } else {
          resolvedDoctorRecord = reqDocRecId
            ? await tx.findDoctorById(reqDocRecId)
            : reqStaffDocId
              ? ((await tx.findDoctorById(reqStaffDocId)) ??
                (await tx.findDoctorByLegacyStaffId(reqStaffDocId)))
              : null;
          const staffDoc =
            reqStaffDocId && !reqDocRecId
              ? await tx.findStaffById(
                  resolvedDoctorRecord?.legacyStaffId ??
                    resolvedDoctorRecord?.staffProfileId ??
                    reqStaffDocId,
                )
              : resolvedDoctorRecord?.legacyStaffId || resolvedDoctorRecord?.staffProfileId
                ? await tx.findStaffById(
                    (resolvedDoctorRecord.legacyStaffId ?? resolvedDoctorRecord.staffProfileId)!,
                  )
                : null;
          nextDoctorRecordId = resolvedDoctorRecord?.id ?? null;
          nextDoctorStaffId = staffDoc?.id ?? null;
          nextDoctorName = resolvedDoctorRecord?.name ?? staffDoc?.name ?? null;
        }
      }

      const nextStart = parsed.data.startTime ?? existing.startTime;
      const nextDuration = parsed.data.durationMinutes ?? existing.durationMinutes;

      let nextEnd = existing.endTime;
      if (!['Cancelled', 'No Show'].includes(nextStatus)) {
        const resSlot = validateAppointmentSlot({
          candidate: {
            id: existing.id,
            patientId: existing.patientId,
            machineId: nextMachine?.id ?? null,
            cabinId: nextCabin?.id ?? null,
            staffId: nextStaff !== undefined ? (nextStaff?.id ?? null) : existing.staffId,
            doctorId: nextDoctorStaffId,
            doctorRecordId: nextDoctorRecordId,
            appointmentDate: nextDate,
            startTime: nextStart,
            durationMinutes: nextDuration,
          },
          existingAppointments: all,
          settings,
        });
        nextEnd = resSlot.endTime;
      }

      // Fee preservation unless explicitly waived or date/type changed while unpaid
      let feeSnapshot = getPreservedConsultationFeeSnapshot(existing);
      let nextFeeWaived = Boolean(existing.feeWaived);
      let nextWaiverReason = existing.feeWaiverReason ?? '';

      const verifiedPaidForApt = payments
        .filter((p) => p.appointmentId === existing.id && p.verificationStatus === 'Verified')
        .reduce((acc, p) => acc + p.amountPaisa, 0);

      if (parsed.data.feeWaived) {
        if (nextAppointmentType !== 'Doctor Consultation') {
          throw new Error('Fee waiver applies only to Doctor Consultation appointments.');
        }
        if (verifiedPaidForApt > 0) {
          throw new Error('Cannot waive fee after a verified consultation payment has been recorded.');
        }
        nextFeeWaived = true;
        nextWaiverReason = parsed.data.feeWaiverReason!.trim();
        feeSnapshot = {
          feePolicyApplied: existing.feePolicyApplied ?? 'Renewal Fee',
          consultationFeePaisa: 0,
        };
      } else if (
        (parsed.data.appointmentDate !== undefined || parsed.data.appointmentType !== undefined) &&
        !nextFeeWaived &&
        verifiedPaidForApt === 0 &&
        patient
      ) {
        const recalculated = evaluateConsultationEntitlement({
          appointmentType: nextAppointmentType,
          appointmentDate: nextDate,
          patient,
          appointments: all.filter((a) => a.id !== existing.id),
          doctor: resolvedDoctorRecord,
        });
        feeSnapshot = {
          feePolicyApplied: recalculated.feePolicyApplied,
          consultationFeePaisa: recalculated.consultationFeePaisa,
        };
      }

      const next: Appointment = {
        ...existing,
        appointmentType: nextAppointmentType,
        serviceType: mapAppointmentServiceType(nextAppointmentType),
        serviceEnrollmentId:
          parsed.data.serviceEnrollmentId !== undefined
            ? parsed.data.serviceEnrollmentId
            : (existing.serviceEnrollmentId ?? null),
        sessionNumber:
          parsed.data.sessionNumber !== undefined
            ? parsed.data.sessionNumber
            : (existing.sessionNumber ?? null),
        machineId: nextMachine?.id ?? '',
        machineName: nextMachine?.name ?? '',
        cabinId: nextCabin?.id ?? null,
        cabinNumber: nextCabin?.cabinNumber ?? null,
        staffId: nextStaff !== undefined ? (nextStaff?.id ?? null) : existing.staffId,
        staffName: nextStaff !== undefined ? (nextStaff?.name ?? null) : existing.staffName,
        doctorId: nextDoctorStaffId,
        doctorRecordId: nextDoctorRecordId,
        doctorName: nextDoctorName,
        appointmentDate: nextDate,
        startTime: nextStart,
        endTime: nextEnd,
        durationMinutes: nextDuration,
        feePolicyApplied: feeSnapshot.feePolicyApplied,
        consultationFeePaisa: feeSnapshot.consultationFeePaisa,
        feeWaived: nextFeeWaived,
        feeWaiverReason: nextWaiverReason,
        status: nextStatus,
        notes: parsed.data.notes ?? existing.notes,
        updatedAt: new Date().toISOString(),
      };

      await tx.updateAppointment(next);

      // Anchor patient's firstConsultationDate when a Doctor Consultation completes
      if (
        patient &&
        next.appointmentType === 'Doctor Consultation' &&
        next.status === 'Completed' &&
        !patient.firstConsultationDate
      ) {
        await tx.updatePatient({
          ...patient,
          firstConsultationDate: next.appointmentDate,
          updatedAt: new Date().toISOString(),
        });
      }

      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: parsed.data.feeWaived ? 'CONSULTATION_FEE_WAIVER' : 'APPOINTMENT_UPDATE',
          module: 'Appointments',
          recordType: 'Appointment',
          recordId: existing.id,
          description: parsed.data.feeWaived
            ? `Waived consultation renewal fee on ${existing.appointmentCode}.`
            : `Updated appointment ${existing.appointmentCode} (${existing.status} -> ${next.status}).`,
          previousValues: {
            status: existing.status,
            date: existing.appointmentDate,
            startTime: existing.startTime,
            consultationFeePaisa: existing.consultationFeePaisa ?? 0,
            feeWaived: Boolean(existing.feeWaived),
          },
          newValues: {
            status: next.status,
            date: next.appointmentDate,
            startTime: next.startTime,
            consultationFeePaisa: next.consultationFeePaisa ?? 0,
            feeWaived: Boolean(next.feeWaived),
          },
          success: true,
          reason: parsed.data.feeWaived ? nextWaiverReason : '',
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ appointment: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update appointment.' });
  }
});

export default router;
