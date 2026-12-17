import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  requireSuperAdmin,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import {
  calculatePaymentDeadlineDate,
  computeExpectedEecpEndTime,
  countCompletedProgress,
  getTreatmentProtocolVersion,
  getTreatmentTargetSessions,
  validateSessionStateTransition,
  validateTreatmentCompletion,
} from '../../shared/eecpRules.ts';
import { bdtToPaisa, calculateNetPackagePaisa } from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import type { EecpMachine } from '../../shared/types.ts';
import { eecpSessionSchema, machineManageSchema, treatmentCreateSchema } from '../../shared/validation.ts';

const router = Router();

const treatmentStatusSchema = z.object({
  status: z.enum(['Planned', 'Active', 'On Hold', 'Completed', 'Discontinued']),
});

router.get('/', requireAuth, requirePermission('eecp.view', 'EECP'), async (_req, res) => {
  try {
    const repo = getRepository();
    const data = await repo.withTransaction(async (tx) => {
      const [treatments, sessions, patients, machines, staff, doctorsCatalog, cabins] = await Promise.all([
        tx.listTreatments(),
        tx.listSessions(),
        tx.listPatients(),
        tx.listMachines(),
        tx.listStaff(),
        tx.listDoctors(),
        tx.listCabins(),
      ]);

      const patientMap = new Map(patients.map((p) => [p.id, p]));
      const enrichedTreatments = treatments.map((t) => {
        const pat = patientMap.get(t.patientId);
        const trtSessions = sessions.filter((s) => s.treatmentId === t.id);
        const targetSessions = getTreatmentTargetSessions(t);
        const protocolVersion = getTreatmentProtocolVersion(t);
        const completedCount = countCompletedProgress(trtSessions, targetSessions);
        return {
          ...t,
          protocolVersion,
          totalSessionsTarget: targetSessions,
          completedSessionsCount: completedCount,
          patientName: pat?.fullName ?? 'Unknown',
          patientCode: pat?.patientCode ?? '',
          patientPhone: pat?.phone ?? '',
        };
      });

      const operators = staff.filter(
        (s) =>
          s.department.toLowerCase().includes('eecp') ||
          s.designation.toLowerCase().includes('operator') ||
          s.designation.toLowerCase().includes('technician'),
      );
      const doctors = staff.filter(
        (s) =>
          s.department.toLowerCase().includes('cardiology') ||
          s.designation.toLowerCase().includes('cardiologist'),
      );

      return {
        treatments: enrichedTreatments,
        sessions,
        machines,
        operators,
        doctors,
        doctorsCatalog,
        cabins,
        patients,
      };
    });
    res.json(data);
  } catch (err) {
    console.error('EECP list error:', err);
    res.status(500).json({ error: 'Unable to load EECP treatments.' });
  }
});

router.post('/treatments', requireAuth, requirePermission('eecp.create', 'EECP'), async (req: AuthenticatedRequest, res) => {
  const parsed = treatmentCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid treatment data' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const treatment = await repo.withTransaction(async (tx) => {
      const patient = await tx.findPatientById(parsed.data.patientId);
      if (!patient) throw new Error('Patient not found.');

      const settings = await tx.getSettings();
      const feePaisa = bdtToPaisa(parsed.data.packageFeeBdt);
      const discountPaisa = bdtToPaisa(parsed.data.discountBdt);
      const netPaisa = calculateNetPackagePaisa(feePaisa, discountPaisa);

      const protocolVersion: 1 | 2 = parsed.data.protocolVersion ?? 2;
      const targetSessions: 35 | 36 = protocolVersion === 1 ? 35 : 36;
      const deadlineDate = calculatePaymentDeadlineDate(
        parsed.data.startDate,
        settings.paymentDeadlineDays ?? 45,
      );

      const requestedDocId = parsed.data.assignedDoctorId ?? null;
      const docRecord = requestedDocId
        ? ((await tx.findDoctorById(requestedDocId)) ??
          (await tx.findDoctorByLegacyStaffId(requestedDocId)))
        : null;
      const staffDoctor = requestedDocId
        ? await tx.findStaffById(
            docRecord?.legacyStaffId ?? docRecord?.staffProfileId ?? requestedDocId,
          )
        : null;
      const resolvedStaffDocId =
        staffDoctor?.id ??
        docRecord?.legacyStaffId ??
        docRecord?.staffProfileId ??
        patient.assignedDoctorId;
      const resolvedDoctorRecordId =
        docRecord?.id ?? patient.assignedDoctorRecordId ?? null;
      const resolvedDoctorName =
        docRecord?.name ?? staffDoctor?.name ?? patient.assignedDoctorName;

      const existing = await tx.listTreatments();
      const now = new Date().toISOString();

      const trtSeq = nextSequenceFromCodes(
        existing.map((t) => t.treatmentCode),
        2001,
      );

      const created = {
        id: `trt-${crypto.randomUUID().slice(0, 8)}`,
        treatmentCode: `LHC-T-${trtSeq}`,
        patientId: patient.id,
        packageFeePaisa: feePaisa,
        discountPaisa,
        netPackagePaisa: netPaisa,
        startDate: parsed.data.startDate,
        expectedCompletionDate: parsed.data.expectedCompletionDate,
        assignedDoctorId: resolvedStaffDocId,
        doctorId: resolvedDoctorRecordId,
        assignedDoctorName: resolvedDoctorName,
        status: 'Active' as const,
        completedSessionsCount: 0,
        totalSessionsTarget: targetSessions,
        protocolVersion,
        paymentDeadlineDate: deadlineDate,
        originalPaymentDeadlineDate: deadlineDate,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertTreatment(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'TREATMENT_CREATE',
          module: 'EECP',
          recordType: 'EecpTreatment',
          recordId: created.id,
          description: `Created ${targetSessions}-session EECP package ${created.treatmentCode} for ${patient.fullName} (${patient.patientCode}).`,
          newValues: {
            treatmentCode: created.treatmentCode,
            protocolVersion,
            totalSessionsTarget: targetSessions,
            packageFeePaisa: feePaisa,
            discountPaisa,
            netPackagePaisa: netPaisa,
            paymentDeadlineDate: deadlineDate,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return created;
    });
    res.status(201).json({ treatment });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create treatment.' });
  }
});

router.patch('/treatments/:id/status', requireAuth, requirePermission('eecp.create', 'EECP'), async (req: AuthenticatedRequest, res) => {
  const parsed = treatmentStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid treatment status.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const updated = await repo.withTransaction(async (tx) => {
      const trt = await tx.findTreatmentById(String(req.params.id));
      if (!trt) throw new Error('Treatment not found.');
      const sessions = await tx.listSessions(trt.id);
      const targetSessions = getTreatmentTargetSessions(trt);

      validateTreatmentCompletion({
        nextStatus: parsed.data.status,
        sessions,
        targetSessions,
      });

      const completedCount = countCompletedProgress(sessions, targetSessions);
      const next = {
        ...trt,
        status: parsed.data.status,
        completedSessionsCount: completedCount,
        completedAt: parsed.data.status === 'Completed' ? new Date().toISOString() : trt.completedAt,
        updatedAt: new Date().toISOString(),
      };
      await tx.updateTreatment(next);

      const pat = await tx.findPatientById(trt.patientId);
      if (pat) {
        if (parsed.data.status === 'Completed' && pat.status === 'Active') {
          await tx.updatePatient({
            ...pat,
            status: 'Treatment Completed',
            updatedAt: new Date().toISOString(),
          });
        } else if (parsed.data.status === 'Active' && pat.status === 'Treatment Completed') {
          await tx.updatePatient({
            ...pat,
            status: 'Active',
            updatedAt: new Date().toISOString(),
          });
        }
      }

      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'TREATMENT_STATUS_UPDATE',
          module: 'EECP',
          recordType: 'EecpTreatment',
          recordId: trt.id,
          description: `Changed treatment ${trt.treatmentCode} status from ${trt.status} to ${next.status} (${completedCount}/${targetSessions}).`,
          previousValues: { status: trt.status },
          newValues: { status: next.status, completedSessionsCount: completedCount },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ treatment: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update treatment status.' });
  }
});

router.post('/sessions', requireAuth, requirePermission('eecp.record_session', 'EECP'), async (req: AuthenticatedRequest, res) => {
  const parsed = eecpSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid session data' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const result = await repo.withTransaction(async (tx) => {
      const trt = await tx.findTreatmentById(parsed.data.treatmentId);
      if (!trt) throw new Error('Treatment package not found.');
      if (trt.status === 'Discontinued') {
        throw new Error('Cannot record sessions on a Discontinued treatment package.');
      }

      const protocolVersion = getTreatmentProtocolVersion(trt);
      const targetSessions = getTreatmentTargetSessions(trt);
      const computed = computeExpectedEecpEndTime(
        parsed.data.startTime,
        parsed.data.sessionNumber,
        protocolVersion,
      );
      const resolvedEndTime =
        protocolVersion === 2
          ? computed.endTime
          : (parsed.data.endTime ?? computed.endTime);

      if (resolvedEndTime <= parsed.data.startTime) {
        throw new Error('Session end time must be after start time.');
      }

      const existingSessions = await tx.listSessions(trt.id);
      validateSessionStateTransition({
        existingSessions,
        sessionNumber: parsed.data.sessionNumber,
        nextStatus: parsed.data.status,
        targetSessions,
      });

      const machine = await tx.findMachineById(parsed.data.machineId);
      if (!machine) throw new Error('Selected EECP machine not found.');
      if (machine.status === 'Maintenance' || machine.status === 'Inactive') {
        throw new Error(`${machine.name} is currently ${machine.status} and cannot be assigned.`);
      }

      const operator = parsed.data.operatorId ? await tx.findStaffById(parsed.data.operatorId) : null;
      const docRecord = parsed.data.doctorId
        ? ((await tx.findDoctorById(parsed.data.doctorId)) ??
          (await tx.findDoctorByLegacyStaffId(parsed.data.doctorId)))
        : null;
      const doctor = parsed.data.doctorId
        ? await tx.findStaffById(
            docRecord?.legacyStaffId ?? docRecord?.staffProfileId ?? parsed.data.doctorId,
          )
        : null;
      const allSessions = await tx.listSessions();
      const sesSeq = nextSequenceFromCodes(
        allSessions.map((s) => s.sessionCode),
        3001,
      );
      const now = new Date().toISOString();

      const session = {
        id: `ses-${crypto.randomUUID().slice(0, 8)}`,
        sessionCode: `SES-${sesSeq}`,
        treatmentId: trt.id,
        patientId: trt.patientId,
        sessionNumber: parsed.data.sessionNumber,
        sessionDate: parsed.data.sessionDate,
        startTime: parsed.data.startTime,
        endTime: resolvedEndTime,
        protocolVersion,
        expectedDurationMinutes: computed.durationMinutes,
        machineId: machine.id,
        machineName: machine.name,
        preBp: parsed.data.preBp,
        postBp: parsed.data.postBp,
        prePulse: parsed.data.prePulse ?? null,
        postPulse: parsed.data.postPulse ?? null,
        dsRatio: parsed.data.dsRatio,
        operatorId: operator?.id ?? null,
        operatorName: operator?.name ?? null,
        doctorId: doctor?.id ?? docRecord?.legacyStaffId ?? trt.assignedDoctorId,
        doctorRecordId: docRecord?.id ?? trt.doctorId ?? null,
        doctorName: docRecord?.name ?? doctor?.name ?? trt.assignedDoctorName,
        notes: parsed.data.notes,
        status: parsed.data.status,
        appointmentId: null,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertSession(session);

      const nextSessions = [...existingSessions, session];
      const nextCount = countCompletedProgress(nextSessions, targetSessions);
      const nextTreatmentStatus =
        nextCount === targetSessions
          ? 'Completed'
          : trt.status === 'Planned' && nextCount > 0
            ? 'Active'
            : trt.status;

      const updatedTreatment = {
        ...trt,
        completedSessionsCount: nextCount,
        status: nextTreatmentStatus,
        completedAt: nextCount === targetSessions && !trt.completedAt ? now : trt.completedAt,
        updatedAt: now,
      };
      await tx.updateTreatment(updatedTreatment);

      if (nextCount === targetSessions) {
        const pat = await tx.findPatientById(trt.patientId);
        if (pat && pat.status === 'Active') {
          await tx.updatePatient({ ...pat, status: 'Treatment Completed', updatedAt: now });
        }
      }

      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: session.status === 'Completed' ? 'SESSION_COMPLETE' : 'SESSION_CREATE',
          module: 'EECP',
          recordType: 'EecpSession',
          recordId: session.id,
          description: `Recorded Session #${session.sessionNumber} (${session.status}, ${computed.durationMinutes}m) for treatment ${trt.treatmentCode}. Progress: ${nextCount}/${targetSessions}.`,
          previousValues: { completedSessionsCount: trt.completedSessionsCount },
          newValues: {
            sessionNumber: session.sessionNumber,
            status: session.status,
            durationMinutes: computed.durationMinutes,
            preBp: session.preBp,
            postBp: session.postBp,
            dsRatio: session.dsRatio,
            completedSessionsCount: nextCount,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );

      return { session, treatment: updatedTreatment };
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to record EECP session.' });
  }
});

router.patch('/sessions/:id', requireAuth, requirePermission('eecp.record_session', 'EECP'), async (req: AuthenticatedRequest, res) => {
  const parsed = eecpSessionSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid session update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findSessionById(String(req.params.id));
      if (!existing) throw new Error('Session not found.');

      const trt = await tx.findTreatmentById(existing.treatmentId);
      if (!trt) throw new Error('Treatment package not found.');
      if (trt.status === 'Discontinued') {
        throw new Error('Cannot modify or complete sessions on a Discontinued treatment package.');
      }

      if (existing.status === 'Completed') {
        if (!hasPermission(actor, 'eecp.correct_session')) {
          throw new Error('Forbidden: Correcting a completed EECP session requires correction permission.');
        }
        if (!parsed.data.correctionReason || parsed.data.correctionReason.trim().length < 5) {
          throw new Error('A correction reason (min 5 characters) is mandatory when editing a completed session.');
        }
      }

      const protocolVersion = getTreatmentProtocolVersion(trt);
      const targetSessions = getTreatmentTargetSessions(trt);
      const nextSessionNumber = parsed.data.sessionNumber ?? existing.sessionNumber;
      const nextStatus = parsed.data.status ?? existing.status;

      const allTrtSessions = await tx.listSessions(trt.id);
      validateSessionStateTransition({
        existingSessions: allTrtSessions,
        targetSessionId: existing.id,
        sessionNumber: nextSessionNumber,
        nextStatus,
        targetSessions,
      });

      const machine = parsed.data.machineId ? await tx.findMachineById(parsed.data.machineId) : null;
      if (parsed.data.machineId && !machine) {
        throw new Error('Selected EECP machine not found.');
      }
      if (
        machine &&
        machine.id !== existing.machineId &&
        (machine.status === 'Maintenance' || machine.status === 'Inactive')
      ) {
        throw new Error(`${machine.name} is currently ${machine.status} and cannot be assigned.`);
      }

      const nextStartTime = parsed.data.startTime ?? existing.startTime;
      const computed = computeExpectedEecpEndTime(
        nextStartTime,
        nextSessionNumber,
        protocolVersion,
      );
      const nextEndTime =
        protocolVersion === 2
          ? computed.endTime
          : (parsed.data.endTime ?? existing.endTime);

      if (nextEndTime <= nextStartTime) {
        throw new Error('Session end time must be after start time.');
      }

      const operator = parsed.data.operatorId ? await tx.findStaffById(parsed.data.operatorId) : null;
      if (parsed.data.operatorId && !operator) {
        throw new Error('Selected operator staff profile not found.');
      }
      const docRecord = parsed.data.doctorId
        ? ((await tx.findDoctorById(parsed.data.doctorId)) ??
          (await tx.findDoctorByLegacyStaffId(parsed.data.doctorId)))
        : null;
      const doctor = parsed.data.doctorId
        ? await tx.findStaffById(
            docRecord?.legacyStaffId ?? docRecord?.staffProfileId ?? parsed.data.doctorId,
          )
        : null;
      if (parsed.data.doctorId && !docRecord && !doctor) {
        throw new Error('Selected doctor not found.');
      }
      const now = new Date().toISOString();

      const updatedSession = {
        ...existing,
        sessionNumber: nextSessionNumber,
        sessionDate: parsed.data.sessionDate ?? existing.sessionDate,
        startTime: nextStartTime,
        endTime: nextEndTime,
        protocolVersion,
        expectedDurationMinutes: computed.durationMinutes,
        machineId: machine ? machine.id : existing.machineId,
        machineName: machine ? machine.name : existing.machineName,
        preBp: parsed.data.preBp ?? existing.preBp,
        postBp: parsed.data.postBp ?? existing.postBp,
        prePulse: parsed.data.prePulse !== undefined ? (parsed.data.prePulse ?? null) : existing.prePulse,
        postPulse: parsed.data.postPulse !== undefined ? (parsed.data.postPulse ?? null) : existing.postPulse,
        dsRatio: parsed.data.dsRatio ?? existing.dsRatio,
        operatorId: operator ? operator.id : existing.operatorId,
        operatorName: operator ? operator.name : existing.operatorName,
        doctorId: doctor ? doctor.id : (docRecord?.legacyStaffId ?? existing.doctorId),
        doctorRecordId: docRecord ? docRecord.id : (existing.doctorRecordId ?? null),
        doctorName: docRecord ? docRecord.name : (doctor ? doctor.name : existing.doctorName),
        notes: parsed.data.notes ?? existing.notes,
        status: nextStatus,
        updatedAt: now,
      };

      await tx.updateSession(updatedSession);

      const updatedList = allTrtSessions.map((s) => (s.id === existing.id ? updatedSession : s));
      const nextCount = countCompletedProgress(updatedList, targetSessions);
      const nextTrtStatus =
        nextCount === targetSessions
          ? ('Completed' as const)
          : trt.status === 'Completed' && nextCount < targetSessions
            ? ('Active' as const)
            : trt.status;
      const updatedTreatment = {
        ...trt,
        completedSessionsCount: nextCount,
        status: nextTrtStatus,
        completedAt: nextCount === targetSessions ? (trt.completedAt ?? now) : null,
        updatedAt: now,
      };
      await tx.updateTreatment(updatedTreatment);

      const pat = await tx.findPatientById(trt.patientId);
      if (pat) {
        if (nextCount === targetSessions && pat.status === 'Active') {
          await tx.updatePatient({ ...pat, status: 'Treatment Completed', updatedAt: now });
        } else if (nextCount < targetSessions && trt.status === 'Completed' && pat.status === 'Treatment Completed') {
          await tx.updatePatient({ ...pat, status: 'Active', updatedAt: now });
        }
      }

      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: existing.status === 'Completed' ? 'SESSION_CORRECTION' : 'SESSION_UPDATE',
          module: 'EECP',
          recordType: 'EecpSession',
          recordId: existing.id,
          description: `Updated Session #${updatedSession.sessionNumber} (${existing.status} -> ${updatedSession.status}) for ${trt.treatmentCode}.`,
          previousValues: {
            sessionNumber: existing.sessionNumber,
            status: existing.status,
            preBp: existing.preBp,
            postBp: existing.postBp,
            dsRatio: existing.dsRatio,
          },
          newValues: {
            sessionNumber: updatedSession.sessionNumber,
            status: updatedSession.status,
            preBp: updatedSession.preBp,
            postBp: updatedSession.postBp,
            dsRatio: updatedSession.dsRatio,
          },
          success: true,
          reason: parsed.data.correctionReason ?? 'Session update',
          ipAddress: getClientIp(req),
        }),
      );

      return { session: updatedSession, treatment: updatedTreatment };
    });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to update session.';
    const status = msg.startsWith('Forbidden')
      ? 403
      : msg.startsWith('Selected ')
        ? 400
        : 409;
    res.status(status).json({ error: msg });
  }
});

router.get('/machines', requireAuth, requirePermission('eecp.view', 'EECP'), async (_req, res) => {
  try {
    const repo = getRepository();
    const machines = await repo.withTransaction(async (tx) => tx.listMachines());
    res.json({ machines });
  } catch (err) {
    console.error('Machines list error:', err);
    res.status(500).json({ error: 'Unable to load EECP machines.' });
  }
});

router.post(
  '/machines',
  requireAuth,
  requireSuperAdmin('EECP'),
  requirePermission('eecp.manage_machines', 'EECP'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = machineManageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid machine details.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;

    try {
      const result = await repo.withTransaction(async (tx) => {
        const machines = await tx.listMachines();
        const dup = machines.find(
          (m) => m.code.toLowerCase() === parsed.data.code.trim().toLowerCase(),
        );
        if (dup) {
          return { status: 409 as const, error: `Machine code "${parsed.data.code}" already exists.` };
        }

        let resolvedRoom = parsed.data.room.trim();
        let resolvedCabinId: string | null = parsed.data.cabinId ?? null;
        if (resolvedCabinId) {
          const cabin = await tx.findCabinById(resolvedCabinId);
          if (!cabin) {
            return { status: 400 as const, error: 'Selected cabin not found.' };
          }
          if (!resolvedRoom) {
            resolvedRoom = `${cabin.cabinNumber} (${cabin.cabinName})`;
          }
        }
        if (!resolvedRoom) {
          resolvedRoom = 'EECP Therapy Bay';
        }

        const now = new Date().toISOString();
        const machine: EecpMachine = {
          id: `mch-${crypto.randomUUID().slice(0, 8)}`,
          code: parsed.data.code.trim(),
          name: parsed.data.name.trim(),
          room: resolvedRoom,
          cabinId: resolvedCabinId,
          model: parsed.data.model,
          serialNumber: parsed.data.serialNumber,
          status: parsed.data.status,
          notes: parsed.data.notes,
          updatedAt: now,
        };

        await tx.insertMachine(machine);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'MACHINE_CREATE',
            module: 'EECP',
            recordType: 'EecpMachine',
            recordId: machine.id,
            description: `Added EECP machine ${machine.code} — ${machine.name} (${machine.room}).`,
            newValues: {
              code: machine.code,
              name: machine.name,
              room: machine.room,
              cabinId: machine.cabinId,
              status: machine.status,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 201 as const, machine };
      });

      if (result.status !== 201) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ machine: result.machine });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to add machine.' });
    }
  },
);

router.patch(
  '/machines/:id',
  requireAuth,
  requireSuperAdmin('EECP'),
  requirePermission('eecp.manage_machines', 'EECP'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = machineManageSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid machine update.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const result = await repo.withTransaction(async (tx) => {
        const m = await tx.findMachineById(String(req.params.id));
        if (!m) return { status: 404 as const, error: 'Machine not found.' };

        const nextCode = parsed.data.code?.trim() ?? m.code;
        if (parsed.data.code !== undefined) {
          const machines = await tx.listMachines();
          const dup = machines.find(
            (x) => x.id !== m.id && x.code.toLowerCase() === nextCode.toLowerCase(),
          );
          if (dup) {
            return { status: 409 as const, error: `Machine code "${nextCode}" already exists.` };
          }
        }

        let nextCabinId = parsed.data.cabinId !== undefined ? parsed.data.cabinId : (m.cabinId ?? null);
        let nextRoom = parsed.data.room !== undefined ? parsed.data.room.trim() : m.room;
        if (nextCabinId) {
          const cabin = await tx.findCabinById(nextCabinId);
          if (!cabin) {
            return { status: 400 as const, error: 'Selected cabin not found.' };
          }
          if (parsed.data.cabinId !== undefined && parsed.data.room === undefined) {
            nextRoom = `${cabin.cabinNumber} (${cabin.cabinName})`;
          }
        }

        const next: EecpMachine = {
          ...m,
          code: nextCode,
          name: parsed.data.name?.trim() ?? m.name,
          room: nextRoom || m.room,
          cabinId: nextCabinId,
          model: parsed.data.model !== undefined ? parsed.data.model : (m.model ?? ''),
          serialNumber:
            parsed.data.serialNumber !== undefined ? parsed.data.serialNumber : (m.serialNumber ?? ''),
          status: parsed.data.status ?? m.status,
          notes: parsed.data.notes ?? m.notes,
          updatedAt: new Date().toISOString(),
        };
        await tx.updateMachine(next);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action:
              parsed.data.status && parsed.data.status !== m.status && Object.keys(parsed.data).length <= 2
                ? 'MACHINE_STATUS_UPDATE'
                : 'MACHINE_UPDATE',
            module: 'EECP',
            recordType: 'EecpMachine',
            recordId: m.id,
            description: `Updated ${next.name} (${next.code}) — status: ${m.status} -> ${next.status}.`,
            previousValues: { code: m.code, name: m.name, room: m.room, cabinId: m.cabinId, status: m.status },
            newValues: { code: next.code, name: next.name, room: next.room, cabinId: next.cabinId, status: next.status },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 200 as const, machine: next };
      });

      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ machine: result.machine });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update machine.' });
    }
  },
);

router.delete(
  '/machines/:id',
  requireAuth,
  requireSuperAdmin('EECP'),
  requirePermission('eecp.manage_machines', 'EECP'),
  async (req: AuthenticatedRequest, res) => {
    const repo = getRepository();
    const actor = req.authUser!;

    try {
      const result = await repo.withTransaction(async (tx) => {
        const m = await tx.findMachineById(String(req.params.id));
        if (!m) return { status: 404 as const, error: 'Machine not found.' };

        const [sessions, appointments] = await Promise.all([
          tx.listSessions(),
          tx.listAppointments(),
        ]);
        const referenced =
          sessions.some((s) => s.machineId === m.id) ||
          appointments.some((a) => a.machineId === m.id);

        if (referenced) {
          const deactivated: EecpMachine = {
            ...m,
            status: 'Inactive',
            updatedAt: new Date().toISOString(),
          };
          await tx.updateMachine(deactivated);
          await tx.insertAuditLog(
            buildAuditLog({
              user: actor,
              action: 'MACHINE_DEACTIVATE',
              module: 'EECP',
              recordType: 'EecpMachine',
              recordId: m.id,
              description: `Marked EECP machine ${m.name} (${m.code}) Inactive because historical sessions/appointments reference it.`,
              previousValues: { status: m.status },
              newValues: { status: 'Inactive' },
              success: true,
              ipAddress: getClientIp(req),
            }),
          );
          return {
            status: 200 as const,
            payload: {
              machine: deactivated,
              deactivated: true,
              message:
                'Machine has historical sessions or appointments and was marked Inactive instead of deleted.',
            },
          };
        }

        await tx.deleteMachine(m.id);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'MACHINE_DELETE',
            module: 'EECP',
            recordType: 'EecpMachine',
            recordId: m.id,
            description: `Deleted unused EECP machine ${m.name} (${m.code}).`,
            previousValues: { code: m.code, name: m.name, room: m.room },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 200 as const, payload: { deleted: true, id: m.id } };
      });

      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result.payload);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to delete machine.' });
    }
  },
);

export default router;
