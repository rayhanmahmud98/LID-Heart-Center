import crypto from 'node:crypto';
import { Router } from 'express';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import { calculatePaymentDeadlineDate } from '../../shared/eecpRules.ts';
import { bdtToPaisa, calculateNetPackagePaisa } from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import { computeEndTime } from '../../shared/scheduling.ts';
import {
  computeServiceBalancePaisa,
  countDetoxCompletedProgress,
  evaluatePaymentDeadline,
  validateDetoxCompletion,
  validateDetoxSessionTransition,
  validateDetoxTargetSessions,
} from '../../shared/serviceRules.ts';
import type { DetoxSession, ServiceEnrollment } from '../../shared/types.ts';
import {
  detoxEnrollmentSchema,
  detoxSessionSchema,
  serviceEnrollmentUpdateSchema,
} from '../../shared/validation.ts';

const router = Router();

router.get('/', requireAuth, requirePermission('detox.view', 'Detox'), async (req, res) => {
  try {
    const patientId = String(req.query.patientId ?? '').trim();
    const today = getDhakaTodayIso(0);
    const repo = getRepository();

    const data = await repo.withTransaction(async (tx) => {
      const [enrollments, sessions, patients, doctors, cabins, staff, payments, refunds, settings] =
        await Promise.all([
          tx.listServiceEnrollments(patientId || undefined),
          tx.listDetoxSessions(),
          tx.listPatients(),
          tx.listDoctors(),
          tx.listCabins(),
          tx.listStaff(),
          tx.listPayments(),
          tx.listRefunds(),
          tx.getSettings(),
        ]);

      const patientMap = new Map(patients.map((p) => [p.id, p]));
      const doctorMap = new Map(doctors.map((d) => [d.id, d]));

      const detoxEnrollments = enrollments
        .filter((se) => se.serviceType === 'DETOX')
        .map((se) => {
          const pat = patientMap.get(se.patientId);
          const doc = se.assignedDoctorId ? doctorMap.get(se.assignedDoctorId) : undefined;
          const enrSessions = sessions.filter((s) => s.enrollmentId === se.id);
          const targetSessions = se.targetSessions ?? 20;
          const completedSessionsCount = countDetoxCompletedProgress(enrSessions, targetSessions);
          const verifiedPaymentsPaisa = payments
            .filter((p) => p.serviceEnrollmentId === se.id && p.verificationStatus === 'Verified')
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const verifiedRefundsPaisa = refunds
            .filter((r) => r.serviceEnrollmentId === se.id && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);

          return {
            ...se,
            targetSessions,
            completedSessionsCount,
            patientName: pat?.fullName ?? 'Unknown',
            patientCode: pat?.patientCode ?? '',
            patientPhone: pat?.phone ?? '',
            assignedDoctorName: doc?.name ?? pat?.assignedDoctorName ?? null,
            ...computeServiceBalancePaisa({
              netChargePaisa: se.netPackagePaisa,
              verifiedPaymentsPaisa,
              verifiedRefundsPaisa,
            }),
            paymentDeadlineStatus: evaluatePaymentDeadline({
              netPackagePaisa: se.netPackagePaisa,
              verifiedPaymentsPaisa,
              verifiedRefundsPaisa,
              startDate: se.startDate,
              paymentDeadlineDate: se.paymentDeadlineDate,
              originalPaymentDeadlineDate: se.originalPaymentDeadlineDate,
              asOfDate: today,
              deadlineDays: settings.paymentDeadlineDays ?? 45,
            }),
          };
        });

      const detoxEnrollmentIds = new Set(detoxEnrollments.map((e) => e.id));
      const filteredSessions = patientId
        ? sessions.filter((s) => detoxEnrollmentIds.has(s.enrollmentId))
        : sessions;

      return {
        enrollments: detoxEnrollments,
        sessions: filteredSessions,
        patients: patients.filter((p) => p.status !== 'Archived'),
        doctors,
        cabins,
        staff,
      };
    });

    res.json(data);
  } catch (err) {
    console.error('Detox list error:', err);
    res.status(500).json({ error: 'Unable to load Detox enrollments and sessions.' });
  }
});

router.get('/:id', requireAuth, requirePermission('detox.view', 'Detox'), async (req, res) => {
  try {
    const repo = getRepository();
    const detail = await repo.withTransaction(async (tx) => {
      const enrollment = await tx.findServiceEnrollmentById(String(req.params.id));
      if (!enrollment || enrollment.serviceType !== 'DETOX') return null;
      const [sessions, patient, doctors] = await Promise.all([
        tx.listDetoxSessions(enrollment.id),
        tx.findPatientById(enrollment.patientId),
        tx.listDoctors(),
      ]);
      const doc = enrollment.assignedDoctorId
        ? doctors.find((d) => d.id === enrollment.assignedDoctorId)
        : null;
      return {
        enrollment: {
          ...enrollment,
          patientName: patient?.fullName ?? 'Unknown',
          patientCode: patient?.patientCode ?? '',
          assignedDoctorName: doc?.name ?? patient?.assignedDoctorName ?? null,
        },
        sessions,
      };
    });
    if (!detail) {
      res.status(404).json({ error: 'Detox enrollment not found.' });
      return;
    }
    res.json(detail);
  } catch (err) {
    console.error('Detox detail error:', err);
    res.status(500).json({ error: 'Unable to load Detox enrollment.' });
  }
});

router.post('/', requireAuth, requirePermission('detox.create', 'Detox'), async (req: AuthenticatedRequest, res) => {
  const parsed = detoxEnrollmentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid Detox enrollment data.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const enrollment = await repo.withTransaction(async (tx) => {
      validateDetoxTargetSessions(parsed.data.targetSessions);
      const [patient, settings, existing] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.getSettings(),
        tx.listServiceEnrollments(),
      ]);

      if (!patient) throw new Error('Patient not found.');
      if (patient.status === 'Archived') {
        throw new Error('Cannot enroll an Archived patient into Detox Medicine.');
      }

      const doctor = parsed.data.assignedDoctorId
        ? ((await tx.findDoctorById(parsed.data.assignedDoctorId)) ??
          (await tx.findDoctorByLegacyStaffId(parsed.data.assignedDoctorId)))
        : null;

      const feePaisa = bdtToPaisa(parsed.data.packageFeeBdt);
      const discountPaisa = bdtToPaisa(parsed.data.discountBdt);
      const netPackagePaisa = calculateNetPackagePaisa(feePaisa, discountPaisa);
      const deadlineDate = calculatePaymentDeadlineDate(
        parsed.data.startDate,
        settings.paymentDeadlineDays ?? 45,
      );
      const seq = nextSequenceFromCodes(
        existing.filter((se) => se.serviceType === 'DETOX').map((se) => se.enrollmentCode),
        3001,
      );
      const now = new Date().toISOString();

      const created: ServiceEnrollment = {
        id: `dtx-${crypto.randomUUID().slice(0, 8)}`,
        enrollmentCode: `DTX-${seq}`,
        patientId: patient.id,
        serviceType: 'DETOX',
        legacyTreatmentId: null,
        assignedDoctorId: doctor?.id ?? patient.assignedDoctorRecordId ?? null,
        legacyDoctorStaffId: doctor?.legacyStaffId ?? doctor?.staffProfileId ?? null,
        packageFeePaisa: feePaisa,
        discountPaisa,
        netPackagePaisa,
        startDate: parsed.data.startDate,
        expectedCompletionDate: parsed.data.expectedCompletionDate,
        paymentDeadlineDate: deadlineDate,
        originalPaymentDeadlineDate: deadlineDate,
        paymentDeadlineExtendedAt: null,
        paymentDeadlineExtensionReason: '',
        paymentDeadlineExtendedBy: null,
        targetSessions: parsed.data.targetSessions,
        completedSessionsCount: 0,
        protocolVersion: 2,
        status: 'Active',
        notes: parsed.data.notes,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertServiceEnrollment(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'DETOX_ENROLLMENT_CREATE',
          module: 'Detox',
          recordType: 'ServiceEnrollment',
          recordId: created.id,
          description: `Created ${parsed.data.targetSessions}-session Detox enrollment ${created.enrollmentCode} for ${patient.fullName}.`,
          newValues: {
            enrollmentCode: created.enrollmentCode,
            targetSessions: created.targetSessions,
            netPackagePaisa: created.netPackagePaisa,
            paymentDeadlineDate: created.paymentDeadlineDate,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return created;
    });

    res.status(201).json({ enrollment });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create Detox enrollment.' });
  }
});

router.patch('/:id', requireAuth, requirePermission('detox.edit', 'Detox'), async (req: AuthenticatedRequest, res) => {
  const parsed = serviceEnrollmentUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid Detox update data.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findServiceEnrollmentById(String(req.params.id));
      if (!existing || existing.serviceType !== 'DETOX') {
        return { status: 404 as const, error: 'Detox enrollment not found.' };
      }

      const sessions = await tx.listDetoxSessions(existing.id);
      const nextTarget = parsed.data.targetSessions ?? existing.targetSessions ?? 20;
      validateDetoxTargetSessions(nextTarget);

      const completedCount = countDetoxCompletedProgress(sessions, nextTarget);
      const highestCompleted = sessions
        .filter((s) => s.status === 'Completed')
        .reduce((max, s) => Math.max(max, s.sessionNumber), 0);

      if (nextTarget < highestCompleted || nextTarget < completedCount) {
        throw new Error(
          `Cannot reduce Detox target sessions below existing completed session #${Math.max(highestCompleted, completedCount)}.`,
        );
      }

      const nextStatus = parsed.data.status ?? existing.status;
      validateDetoxCompletion({
        nextStatus,
        sessions,
        targetSessions: nextTarget,
      });

      const resolvedDoctor =
        parsed.data.assignedDoctorId !== undefined
          ? parsed.data.assignedDoctorId
            ? ((await tx.findDoctorById(parsed.data.assignedDoctorId)) ??
              (await tx.findDoctorByLegacyStaffId(parsed.data.assignedDoctorId)))
            : null
          : undefined;

      const now = new Date().toISOString();
      const updated: ServiceEnrollment = {
        ...existing,
        assignedDoctorId:
          resolvedDoctor !== undefined ? (resolvedDoctor?.id ?? null) : existing.assignedDoctorId,
        legacyDoctorStaffId:
          resolvedDoctor !== undefined
            ? (resolvedDoctor?.legacyStaffId ?? resolvedDoctor?.staffProfileId ?? null)
            : existing.legacyDoctorStaffId,
        expectedCompletionDate:
          parsed.data.expectedCompletionDate ?? existing.expectedCompletionDate,
        targetSessions: nextTarget,
        completedSessionsCount: completedCount,
        status: nextStatus,
        notes: parsed.data.notes ?? existing.notes,
        completedAt: nextStatus === 'Completed' ? (existing.completedAt ?? now) : nextStatus === 'Active' ? null : existing.completedAt,
        updatedAt: now,
      };

      await tx.updateServiceEnrollment(updated);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'DETOX_ENROLLMENT_UPDATE',
          module: 'Detox',
          recordType: 'ServiceEnrollment',
          recordId: existing.id,
          description: `Updated Detox enrollment ${existing.enrollmentCode} (${existing.status} -> ${updated.status}, target: ${nextTarget}).`,
          previousValues: { status: existing.status, targetSessions: existing.targetSessions },
          newValues: { status: updated.status, targetSessions: updated.targetSessions },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return { status: 200 as const, enrollment: updated };
    });

    if (result.status !== 200) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ enrollment: result.enrollment });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update Detox enrollment.' });
  }
});

router.get('/:id/sessions', requireAuth, requirePermission('detox.view', 'Detox'), async (req, res) => {
  try {
    const repo = getRepository();
    const result = await repo.withTransaction(async (tx) => {
      const enrollment = await tx.findServiceEnrollmentById(String(req.params.id));
      if (!enrollment || enrollment.serviceType !== 'DETOX') return null;
      const sessions = await tx.listDetoxSessions(enrollment.id);
      return { enrollment, sessions };
    });
    if (!result) {
      res.status(404).json({ error: 'Detox enrollment not found.' });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('Detox sessions list error:', err);
    res.status(500).json({ error: 'Unable to load Detox sessions.' });
  }
});

router.post(
  '/:id/sessions',
  requireAuth,
  requirePermission('detox.record_session', 'Detox'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = detoxSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid Detox session data.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    const enrollmentId = String(req.params.id);

    try {
      const result = await repo.withTransaction(async (tx) => {
        const enrollment = await tx.findServiceEnrollmentById(enrollmentId);
        if (!enrollment || enrollment.serviceType !== 'DETOX') {
          return { status: 404 as const, error: 'Detox enrollment not found.' };
        }
        if (parsed.data.enrollmentId && parsed.data.enrollmentId !== enrollment.id) {
          throw new Error('Enrollment ID in body does not match route parameter.');
        }
        if (enrollment.status === 'Discontinued') {
          throw new Error('Cannot record Detox sessions on a Discontinued enrollment.');
        }

        const targetSessions = enrollment.targetSessions ?? 20;
        const resolvedEndTime =
          parsed.data.endTime ??
          computeEndTime(parsed.data.startTime, parsed.data.durationMinutes ?? 45);

        const existingSessions = await tx.listDetoxSessions(enrollment.id);
        validateDetoxSessionTransition({
          existingSessions,
          sessionNumber: parsed.data.sessionNumber,
          nextStatus: parsed.data.status,
          targetSessions,
          startTime: parsed.data.startTime,
          endTime: resolvedEndTime,
        });

        let cabinNumber: string | null = null;
        if (parsed.data.cabinId) {
          const cabin = await tx.findCabinById(parsed.data.cabinId);
          if (!cabin) throw new Error('Selected cabin not found.');
          if (cabin.status === 'Maintenance' || cabin.status === 'Inactive') {
            throw new Error(`Cabin ${cabin.cabinNumber} is ${cabin.status} and cannot be assigned.`);
          }
          cabinNumber = cabin.cabinNumber;
        }

        const doctor = parsed.data.doctorId
          ? ((await tx.findDoctorById(parsed.data.doctorId)) ??
            (await tx.findDoctorByLegacyStaffId(parsed.data.doctorId)))
          : enrollment.assignedDoctorId
            ? await tx.findDoctorById(enrollment.assignedDoctorId)
            : null;
        const staffMember = parsed.data.staffId
          ? await tx.findStaffById(parsed.data.staffId)
          : null;

        const allDetoxSessions = await tx.listDetoxSessions();
        const seq = nextSequenceFromCodes(
          allDetoxSessions.map((s) => s.sessionCode),
          4001,
        );
        const now = new Date().toISOString();

        const created: DetoxSession = {
          id: `dses-${crypto.randomUUID().slice(0, 8)}`,
          sessionCode: `DSES-${seq}`,
          enrollmentId: enrollment.id,
          patientId: enrollment.patientId,
          sessionNumber: parsed.data.sessionNumber,
          sessionDate: parsed.data.sessionDate,
          startTime: parsed.data.startTime,
          endTime: resolvedEndTime,
          cabinId: parsed.data.cabinId ?? null,
          cabinNumber,
          doctorId: doctor?.id ?? null,
          doctorName: doctor?.name ?? null,
          staffId: staffMember?.id ?? null,
          staffName: staffMember?.name ?? null,
          detoxRegimen: parsed.data.detoxRegimen,
          vitalsNotes: parsed.data.vitalsNotes,
          notes: parsed.data.notes,
          status: parsed.data.status,
          appointmentId: null,
          createdAt: now,
          updatedAt: now,
        };

        await tx.insertDetoxSession(created);

        const nextSessions = [...existingSessions, created];
        const nextCount = countDetoxCompletedProgress(nextSessions, targetSessions);
        const nextStatus =
          nextCount === targetSessions
            ? ('Completed' as const)
            : enrollment.status === 'Planned' && nextCount > 0
              ? ('Active' as const)
              : enrollment.status;

        const updatedEnrollment: ServiceEnrollment = {
          ...enrollment,
          completedSessionsCount: nextCount,
          status: nextStatus,
          completedAt:
            nextCount === targetSessions && !enrollment.completedAt
              ? now
              : enrollment.completedAt,
          updatedAt: now,
        };
        await tx.updateServiceEnrollment(updatedEnrollment);

        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: created.status === 'Completed' ? 'DETOX_SESSION_COMPLETE' : 'DETOX_SESSION_CREATE',
            module: 'Detox',
            recordType: 'DetoxSession',
            recordId: created.id,
            description: `Recorded Detox session #${created.sessionNumber} (${created.status}, ${created.startTime}-${created.endTime}) for ${enrollment.enrollmentCode}. Progress: ${nextCount}/${targetSessions}.`,
            previousValues: { completedSessionsCount: enrollment.completedSessionsCount },
            newValues: {
              sessionNumber: created.sessionNumber,
              status: created.status,
              startTime: created.startTime,
              endTime: created.endTime,
              completedSessionsCount: nextCount,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );

        return { status: 201 as const, session: created, enrollment: updatedEnrollment };
      });

      if (result.status !== 201) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ session: result.session, enrollment: result.enrollment });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to record Detox session.' });
    }
  },
);

router.patch(
  '/sessions/:sessionId',
  requireAuth,
  requirePermission('detox.record_session', 'Detox'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = detoxSessionSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid Detox session update.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;

    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.findDetoxSessionById(String(req.params.sessionId));
        if (!existing) return { status: 404 as const, error: 'Detox session not found.' };

        const enrollment = await tx.findServiceEnrollmentById(existing.enrollmentId);
        if (!enrollment || enrollment.serviceType !== 'DETOX') {
          return { status: 404 as const, error: 'Associated Detox enrollment not found.' };
        }
        if (enrollment.status === 'Discontinued') {
          throw new Error('Cannot modify Detox sessions on a Discontinued enrollment.');
        }

        if (existing.status === 'Completed') {
          if (!hasPermission(actor, 'detox.correct_session')) {
            return {
              status: 403 as const,
              error: 'Forbidden: Correcting a completed Detox session requires detox.correct_session permission.',
            };
          }
          if (!parsed.data.correctionReason || parsed.data.correctionReason.trim().length < 5) {
            throw new Error(
              'A correction reason (min 5 characters) is mandatory when editing a completed Detox session.',
            );
          }
        }

        const targetSessions = enrollment.targetSessions ?? 20;
        const nextSessionNumber = parsed.data.sessionNumber ?? existing.sessionNumber;
        const nextStatus = parsed.data.status ?? existing.status;
        const nextStartTime = parsed.data.startTime ?? existing.startTime;
        const nextEndTime =
          parsed.data.endTime ??
          (parsed.data.durationMinutes !== undefined
            ? computeEndTime(nextStartTime, parsed.data.durationMinutes)
            : existing.endTime);

        const allEnrSessions = await tx.listDetoxSessions(enrollment.id);
        validateDetoxSessionTransition({
          existingSessions: allEnrSessions,
          targetSessionId: existing.id,
          sessionNumber: nextSessionNumber,
          nextStatus,
          targetSessions,
          startTime: nextStartTime,
          endTime: nextEndTime,
        });

        let nextCabinId = existing.cabinId;
        let nextCabinNumber = existing.cabinNumber ?? null;
        if (parsed.data.cabinId !== undefined) {
          if (parsed.data.cabinId === null) {
            nextCabinId = null;
            nextCabinNumber = null;
          } else {
            const cabin = await tx.findCabinById(parsed.data.cabinId);
            if (!cabin) throw new Error('Selected cabin not found.');
            if (
              cabin.id !== existing.cabinId &&
              (cabin.status === 'Maintenance' || cabin.status === 'Inactive')
            ) {
              throw new Error(`Cabin ${cabin.cabinNumber} is ${cabin.status} and cannot be assigned.`);
            }
            nextCabinId = cabin.id;
            nextCabinNumber = cabin.cabinNumber;
          }
        }

        const doctor =
          parsed.data.doctorId !== undefined
            ? parsed.data.doctorId
              ? ((await tx.findDoctorById(parsed.data.doctorId)) ??
                (await tx.findDoctorByLegacyStaffId(parsed.data.doctorId)))
              : null
            : undefined;
        const staffMember =
          parsed.data.staffId !== undefined
            ? parsed.data.staffId
              ? await tx.findStaffById(parsed.data.staffId)
              : null
            : undefined;

        const now = new Date().toISOString();
        const updatedSession: DetoxSession = {
          ...existing,
          sessionNumber: nextSessionNumber,
          sessionDate: parsed.data.sessionDate ?? existing.sessionDate,
          startTime: nextStartTime,
          endTime: nextEndTime,
          cabinId: nextCabinId,
          cabinNumber: nextCabinNumber,
          doctorId: doctor !== undefined ? (doctor?.id ?? null) : existing.doctorId,
          doctorName: doctor !== undefined ? (doctor?.name ?? null) : existing.doctorName,
          staffId: staffMember !== undefined ? (staffMember?.id ?? null) : existing.staffId,
          staffName: staffMember !== undefined ? (staffMember?.name ?? null) : existing.staffName,
          detoxRegimen: parsed.data.detoxRegimen ?? existing.detoxRegimen,
          vitalsNotes: parsed.data.vitalsNotes ?? existing.vitalsNotes,
          notes: parsed.data.notes ?? existing.notes,
          status: nextStatus,
          updatedAt: now,
        };

        await tx.updateDetoxSession(updatedSession);

        const nextList = allEnrSessions.map((s) => (s.id === existing.id ? updatedSession : s));
        const nextCount = countDetoxCompletedProgress(nextList, targetSessions);
        const nextEnrStatus =
          nextCount === targetSessions
            ? ('Completed' as const)
            : enrollment.status === 'Completed' && nextCount < targetSessions
              ? ('Active' as const)
              : enrollment.status;

        const updatedEnrollment: ServiceEnrollment = {
          ...enrollment,
          completedSessionsCount: nextCount,
          status: nextEnrStatus,
          completedAt: nextCount === targetSessions ? (enrollment.completedAt ?? now) : null,
          updatedAt: now,
        };
        await tx.updateServiceEnrollment(updatedEnrollment);

        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action:
              existing.status === 'Completed' ? 'DETOX_SESSION_CORRECTION' : 'DETOX_SESSION_UPDATE',
            module: 'Detox',
            recordType: 'DetoxSession',
            recordId: existing.id,
            description: `Updated Detox session #${updatedSession.sessionNumber} (${existing.status} -> ${updatedSession.status}) for ${enrollment.enrollmentCode}.`,
            previousValues: {
              sessionNumber: existing.sessionNumber,
              status: existing.status,
              startTime: existing.startTime,
              endTime: existing.endTime,
            },
            newValues: {
              sessionNumber: updatedSession.sessionNumber,
              status: updatedSession.status,
              startTime: updatedSession.startTime,
              endTime: updatedSession.endTime,
            },
            success: true,
            reason: parsed.data.correctionReason ?? 'Detox session update',
            ipAddress: getClientIp(req),
          }),
        );

        return { status: 200 as const, session: updatedSession, enrollment: updatedEnrollment };
      });

      if (result.status === 403) {
        await repo.appendAuditLog(
          buildAuditLog({
            user: actor,
            action: 'ACCESS_DENIED',
            module: 'Detox',
            recordType: 'DetoxSession',
            recordId: String(req.params.sessionId),
            description: result.error,
            success: false,
            reason: result.error,
            ipAddress: getClientIp(req),
          }),
        );
        res.status(403).json({ error: result.error });
        return;
      }
      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ session: result.session, enrollment: result.enrollment });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update Detox session.' });
    }
  },
);

export default router;
