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
import { countCompletedProgress, validateSessionStateTransition, validateTreatmentCompletion } from '../../shared/eecpRules.ts';
import { bdtToPaisa, calculateNetPackagePaisa } from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import { eecpSessionSchema, treatmentCreateSchema } from '../../shared/validation.ts';

const router = Router();

const treatmentStatusSchema = z.object({
  status: z.enum(['Planned', 'Active', 'On Hold', 'Completed', 'Discontinued']),
});

const machineStatusSchema = z.object({
  status: z.enum(['Available', 'In Use', 'Maintenance']),
  notes: z.string().max(300).optional(),
});

router.get('/', requireAuth, requirePermission('eecp.view', 'EECP'), async (_req, res) => {
  try {
    const repo = getRepository();
    const data = await repo.withTransaction(async (tx) => {
      const [treatments, sessions, patients, machines, staff] = await Promise.all([
        tx.listTreatments(),
        tx.listSessions(),
        tx.listPatients(),
        tx.listMachines(),
        tx.listStaff(),
      ]);

      const patientMap = new Map(patients.map((p) => [p.id, p]));
      const enrichedTreatments = treatments.map((t) => {
        const pat = patientMap.get(t.patientId);
        const trtSessions = sessions.filter((s) => s.treatmentId === t.id);
        const completedCount = countCompletedProgress(trtSessions);
        return {
          ...t,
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

      return { treatments: enrichedTreatments, sessions, machines, operators, doctors, patients };
    });
    res.json(data);
  } catch (err) {
    console.error('EECP list error:', err);
    res.status(500).json({ error: 'Unable to load EECP treatments.' });
  }
});

router.post('/treatments', requireAuth, requirePermission('eecp.manage', 'EECP'), async (req: AuthenticatedRequest, res) => {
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

      const feePaisa = bdtToPaisa(parsed.data.packageFeeBdt);
      const discountPaisa = bdtToPaisa(parsed.data.discountBdt);
      const netPaisa = calculateNetPackagePaisa(feePaisa, discountPaisa);

      const doctor = parsed.data.assignedDoctorId
        ? await tx.findStaffById(parsed.data.assignedDoctorId)
        : null;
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
        assignedDoctorId: doctor?.id ?? patient.assignedDoctorId,
        assignedDoctorName: doctor?.name ?? patient.assignedDoctorName,
        status: 'Active' as const,
        completedSessionsCount: 0,
        totalSessionsTarget: 35 as const,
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
          description: `Created 35-session EECP package ${created.treatmentCode} for ${patient.fullName} (${patient.patientCode}).`,
          newValues: {
            treatmentCode: created.treatmentCode,
            packageFeePaisa: feePaisa,
            discountPaisa,
            netPackagePaisa: netPaisa,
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

router.patch('/treatments/:id/status', requireAuth, requirePermission('eecp.manage', 'EECP'), async (req: AuthenticatedRequest, res) => {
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

      validateTreatmentCompletion({ nextStatus: parsed.data.status, sessions });

      const completedCount = countCompletedProgress(sessions);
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
          description: `Changed treatment ${trt.treatmentCode} status from ${trt.status} to ${next.status} (${completedCount}/35).`,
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

router.post('/sessions', requireAuth, requirePermission('eecp.complete_session', 'EECP'), async (req: AuthenticatedRequest, res) => {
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
      if (parsed.data.endTime <= parsed.data.startTime) {
        throw new Error('Session end time must be after start time.');
      }

      const existingSessions = await tx.listSessions(trt.id);
      validateSessionStateTransition({
        existingSessions,
        sessionNumber: parsed.data.sessionNumber,
        nextStatus: parsed.data.status,
      });

      const machine = await tx.findMachineById(parsed.data.machineId);
      if (!machine) throw new Error('Selected EECP machine not found.');
      if (machine.status === 'Maintenance') {
        throw new Error(`${machine.name} is currently in Maintenance and cannot be assigned.`);
      }

      const operator = parsed.data.operatorId ? await tx.findStaffById(parsed.data.operatorId) : null;
      const doctor = parsed.data.doctorId ? await tx.findStaffById(parsed.data.doctorId) : null;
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
        endTime: parsed.data.endTime,
        machineId: machine.id,
        machineName: machine.name,
        preBp: parsed.data.preBp,
        postBp: parsed.data.postBp,
        prePulse: parsed.data.prePulse ?? null,
        postPulse: parsed.data.postPulse ?? null,
        dsRatio: parsed.data.dsRatio,
        operatorId: operator?.id ?? null,
        operatorName: operator?.name ?? null,
        doctorId: doctor?.id ?? trt.assignedDoctorId,
        doctorName: doctor?.name ?? trt.assignedDoctorName,
        notes: parsed.data.notes,
        status: parsed.data.status,
        appointmentId: null,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertSession(session);

      const nextSessions = [...existingSessions, session];
      const nextCount = countCompletedProgress(nextSessions);
      const nextTreatmentStatus =
        nextCount === 35 ? 'Completed' : trt.status === 'Planned' && nextCount > 0 ? 'Active' : trt.status;

      const updatedTreatment = {
        ...trt,
        completedSessionsCount: nextCount,
        status: nextTreatmentStatus,
        completedAt: nextCount === 35 && !trt.completedAt ? now : trt.completedAt,
        updatedAt: now,
      };
      await tx.updateTreatment(updatedTreatment);

      if (nextCount === 35) {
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
          description: `Recorded Session #${session.sessionNumber} (${session.status}) for treatment ${trt.treatmentCode}. Progress: ${nextCount}/35.`,
          previousValues: { completedSessionsCount: trt.completedSessionsCount },
          newValues: {
            sessionNumber: session.sessionNumber,
            status: session.status,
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

router.patch('/sessions/:id', requireAuth, requirePermission('eecp.complete_session', 'EECP'), async (req: AuthenticatedRequest, res) => {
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

      // Corrections to an already Completed session require correction permission & reason
      if (existing.status === 'Completed') {
        if (!hasPermission(actor, 'eecp.correct_session')) {
          throw new Error('Forbidden: Correcting a completed EECP session requires correction permission.');
        }
        if (!parsed.data.correctionReason || parsed.data.correctionReason.trim().length < 5) {
          throw new Error('A correction reason (min 5 characters) is mandatory when editing a completed session.');
        }
      }

      const nextSessionNumber = parsed.data.sessionNumber ?? existing.sessionNumber;
      const nextStatus = parsed.data.status ?? existing.status;

      const allTrtSessions = await tx.listSessions(trt.id);
      validateSessionStateTransition({
        existingSessions: allTrtSessions,
        targetSessionId: existing.id,
        sessionNumber: nextSessionNumber,
        nextStatus,
      });

      const machine = parsed.data.machineId ? await tx.findMachineById(parsed.data.machineId) : null;
      if (machine && machine.id !== existing.machineId && machine.status === 'Maintenance') {
        throw new Error(`${machine.name} is currently in Maintenance and cannot be assigned.`);
      }
      const nextStartTime = parsed.data.startTime ?? existing.startTime;
      const nextEndTime = parsed.data.endTime ?? existing.endTime;
      if (nextEndTime <= nextStartTime) {
        throw new Error('Session end time must be after start time.');
      }

      const operator = parsed.data.operatorId ? await tx.findStaffById(parsed.data.operatorId) : null;
      const doctor = parsed.data.doctorId ? await tx.findStaffById(parsed.data.doctorId) : null;
      const now = new Date().toISOString();

      const updatedSession = {
        ...existing,
        sessionNumber: nextSessionNumber,
        sessionDate: parsed.data.sessionDate ?? existing.sessionDate,
        startTime: nextStartTime,
        endTime: nextEndTime,
        machineId: machine ? machine.id : existing.machineId,
        machineName: machine ? machine.name : existing.machineName,
        preBp: parsed.data.preBp ?? existing.preBp,
        postBp: parsed.data.postBp ?? existing.postBp,
        prePulse: parsed.data.prePulse !== undefined ? (parsed.data.prePulse ?? null) : existing.prePulse,
        postPulse: parsed.data.postPulse !== undefined ? (parsed.data.postPulse ?? null) : existing.postPulse,
        dsRatio: parsed.data.dsRatio ?? existing.dsRatio,
        operatorId: operator ? operator.id : existing.operatorId,
        operatorName: operator ? operator.name : existing.operatorName,
        doctorId: doctor ? doctor.id : existing.doctorId,
        doctorName: doctor ? doctor.name : existing.doctorName,
        notes: parsed.data.notes ?? existing.notes,
        status: nextStatus,
        updatedAt: now,
      };

      await tx.updateSession(updatedSession);

      const updatedList = allTrtSessions.map((s) => (s.id === existing.id ? updatedSession : s));
      const nextCount = countCompletedProgress(updatedList);
      const nextTrtStatus =
        nextCount === 35
          ? ('Completed' as const)
          : trt.status === 'Completed' && nextCount < 35
            ? ('Active' as const)
            : trt.status;
      const updatedTreatment = {
        ...trt,
        completedSessionsCount: nextCount,
        status: nextTrtStatus,
        completedAt: nextCount === 35 ? (trt.completedAt ?? now) : null,
        updatedAt: now,
      };
      await tx.updateTreatment(updatedTreatment);

      const pat = await tx.findPatientById(trt.patientId);
      if (pat) {
        if (nextCount === 35 && pat.status === 'Active') {
          await tx.updatePatient({ ...pat, status: 'Treatment Completed', updatedAt: now });
        } else if (nextCount < 35 && trt.status === 'Completed' && pat.status === 'Treatment Completed') {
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
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update session.' });
  }
});

router.patch('/machines/:id', requireAuth, requirePermission('eecp.manage', 'EECP'), async (req: AuthenticatedRequest, res) => {
  const parsed = machineStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid machine status.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const m = await tx.findMachineById(String(req.params.id));
      if (!m) throw new Error('Machine not found.');
      const next = { ...m, status: parsed.data.status, notes: parsed.data.notes ?? m.notes };
      await tx.updateMachine(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'MACHINE_STATUS_UPDATE',
          module: 'EECP',
          recordType: 'EecpMachine',
          recordId: m.id,
          description: `Updated ${m.name} status from ${m.status} to ${next.status}.`,
          previousValues: { status: m.status },
          newValues: { status: next.status },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ machine: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update machine.' });
  }
});

export default router;
