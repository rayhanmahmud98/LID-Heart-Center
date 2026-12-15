import crypto from 'node:crypto';
import { Router } from 'express';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import {
  buildAuditLog,
  getClientIp,
  requireAnyPermission,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import {
  calculatePaymentDeadlineDate,
  countCompletedProgress,
  getTreatmentProtocolVersion,
  getTreatmentTargetSessions,
  validateTreatmentCompletion,
} from '../../shared/eecpRules.ts';
import { bdtToPaisa, calculateNetPackagePaisa } from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import {
  computeServiceBalancePaisa,
  evaluatePaymentDeadline,
  validateDetoxCompletion,
  validateDetoxTargetSessions,
  validatePaymentDeadlineExtension,
} from '../../shared/serviceRules.ts';
import type { PermissionKey, ServiceEnrollment, ServiceType } from '../../shared/types.ts';
import {
  paymentDeadlineExtensionSchema,
  serviceEnrollmentCreateSchema,
  serviceEnrollmentUpdateSchema,
} from '../../shared/validation.ts';

const router = Router();

function createPermissionForService(serviceType: ServiceType): PermissionKey {
  if (serviceType === 'EECP') return 'eecp.create';
  if (serviceType === 'DETOX') return 'detox.create';
  return 'diet.create';
}

function editPermissionForService(serviceType: ServiceType): PermissionKey {
  if (serviceType === 'EECP') return 'eecp.create';
  if (serviceType === 'DETOX') return 'detox.edit';
  return 'diet.edit_plan';
}

function matchesEnrollmentPayment(
  enrollment: Pick<ServiceEnrollment, 'id' | 'legacyTreatmentId'>,
  record: { serviceEnrollmentId?: string | null; treatmentId?: string | null },
): boolean {
  if (record.serviceEnrollmentId && record.serviceEnrollmentId === enrollment.id) return true;
  if (
    enrollment.legacyTreatmentId &&
    record.treatmentId &&
    record.treatmentId === enrollment.legacyTreatmentId
  ) {
    return true;
  }
  return false;
}

router.get(
  '/',
  requireAuth,
  requireAnyPermission(
    ['patients.view', 'eecp.view', 'detox.view', 'diet.view', 'payments.view'],
    'ServiceEnrollments',
  ),
  async (req, res) => {
    try {
      const patientId = String(req.query.patientId ?? '').trim();
      const serviceType = String(req.query.serviceType ?? '').trim();
      const statusFilter = String(req.query.status ?? '').trim();
      const today = getDhakaTodayIso(0);

      const repo = getRepository();
      const data = await repo.withTransaction(async (tx) => {
        const [enrollments, patients, doctors, payments, refunds, settings] = await Promise.all([
          tx.listServiceEnrollments(patientId || undefined),
          tx.listPatients(),
          tx.listDoctors(),
          tx.listPayments(),
          tx.listRefunds(),
          tx.getSettings(),
        ]);

        const patientMap = new Map(patients.map((p) => [p.id, p]));
        const doctorMap = new Map(doctors.map((d) => [d.id, d]));

        const enriched = enrollments
          .filter((se) => {
            if (serviceType && serviceType !== 'ALL' && se.serviceType !== serviceType) return false;
            if (statusFilter && statusFilter !== 'ALL' && se.status !== statusFilter) return false;
            return true;
          })
          .map((se) => {
            const patient = patientMap.get(se.patientId);
            const doc = se.assignedDoctorId ? doctorMap.get(se.assignedDoctorId) : undefined;
            const sePayments = payments.filter((p) => matchesEnrollmentPayment(se, p));
            const verifiedPaymentsPaisa = sePayments
              .filter((p) => p.verificationStatus === 'Verified')
              .reduce((acc, p) => acc + p.amountPaisa, 0);
            const pendingPaymentsPaisa = sePayments
              .filter((p) => p.verificationStatus === 'Pending Verification')
              .reduce((acc, p) => acc + p.amountPaisa, 0);
            const verifiedRefundsPaisa = refunds
              .filter((r) => matchesEnrollmentPayment(se, r) && r.verificationStatus === 'Verified')
              .reduce((acc, r) => acc + r.amountPaisa, 0);

            const balance = computeServiceBalancePaisa({
              netChargePaisa: se.netPackagePaisa,
              verifiedPaymentsPaisa,
              pendingPaymentsPaisa,
              verifiedRefundsPaisa,
            });
            const paymentDeadlineStatus = evaluatePaymentDeadline({
              netPackagePaisa: se.netPackagePaisa,
              verifiedPaymentsPaisa,
              verifiedRefundsPaisa,
              startDate: se.startDate,
              paymentDeadlineDate: se.paymentDeadlineDate,
              originalPaymentDeadlineDate: se.originalPaymentDeadlineDate,
              asOfDate: today,
              deadlineDays: settings.paymentDeadlineDays ?? 45,
            });

            return {
              ...se,
              patientName: patient?.fullName ?? 'Unknown',
              patientCode: patient?.patientCode ?? '',
              assignedDoctorName: doc?.name ?? patient?.assignedDoctorName ?? null,
              ...balance,
              paymentDeadlineStatus,
            };
          });

        return { enrollments: enriched };
      });

      res.json(data);
    } catch (err) {
      console.error('Service enrollments list error:', err);
      res.status(500).json({ error: 'Unable to load service enrollments.' });
    }
  },
);

router.get(
  '/:id',
  requireAuth,
  requireAnyPermission(
    ['patients.view', 'eecp.view', 'detox.view', 'diet.view', 'payments.view'],
    'ServiceEnrollments',
  ),
  async (req, res) => {
    try {
      const today = getDhakaTodayIso(0);
      const repo = getRepository();
      const enrollment = await repo.withTransaction(async (tx) => {
        const se = await tx.findServiceEnrollmentById(String(req.params.id));
        if (!se) return null;
        const [patient, doctors, payments, refunds, settings] = await Promise.all([
          tx.findPatientById(se.patientId),
          tx.listDoctors(),
          tx.listPayments(),
          tx.listRefunds(),
          tx.getSettings(),
        ]);
        const doc = se.assignedDoctorId ? doctors.find((d) => d.id === se.assignedDoctorId) : null;
        const sePayments = payments.filter((p) => matchesEnrollmentPayment(se, p));
        const verifiedPaymentsPaisa = sePayments
          .filter((p) => p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const pendingPaymentsPaisa = sePayments
          .filter((p) => p.verificationStatus === 'Pending Verification')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const verifiedRefundsPaisa = refunds
          .filter((r) => matchesEnrollmentPayment(se, r) && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);

        return {
          ...se,
          patientName: patient?.fullName ?? 'Unknown',
          patientCode: patient?.patientCode ?? '',
          assignedDoctorName: doc?.name ?? patient?.assignedDoctorName ?? null,
          ...computeServiceBalancePaisa({
            netChargePaisa: se.netPackagePaisa,
            verifiedPaymentsPaisa,
            pendingPaymentsPaisa,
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

      if (!enrollment) {
        res.status(404).json({ error: 'Service enrollment not found.' });
        return;
      }
      res.json({ enrollment });
    } catch (err) {
      console.error('Service enrollment detail error:', err);
      res.status(500).json({ error: 'Unable to load service enrollment.' });
    }
  },
);

router.post('/', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = serviceEnrollmentCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid enrollment input.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  const requiredPerm = createPermissionForService(parsed.data.serviceType);
  if (!hasPermission(actor, requiredPerm)) {
    await repo.appendAuditLog(
      buildAuditLog({
        user: actor,
        action: 'ACCESS_DENIED',
        module: 'ServiceEnrollments',
        recordType: 'Permission',
        recordId: requiredPerm,
        description: `Unauthorized attempt by ${actor.name} (${actor.role}) creating ${parsed.data.serviceType} enrollment.`,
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

  try {
    const created = await repo.withTransaction(async (tx) => {
      const [patient, settings, existingEnrollments, existingTreatments] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.getSettings(),
        tx.listServiceEnrollments(),
        tx.listTreatments(),
      ]);

      if (!patient) throw new Error('Patient not found.');
      if (patient.status === 'Archived') {
        throw new Error('Cannot enroll an Archived patient into a service.');
      }

      const resolvedDoctor = parsed.data.assignedDoctorId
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
      const now = new Date().toISOString();

      if (parsed.data.serviceType === 'EECP') {
        const protocolVersion: 1 | 2 = parsed.data.protocolVersion ?? 2;
        const targetSessions: 35 | 36 =
          parsed.data.targetSessions === 35 || protocolVersion === 1 ? 35 : 36;
        const trtSeq = nextSequenceFromCodes(
          existingTreatments.map((t) => t.treatmentCode),
          2001,
        );
        const id = `trt-${crypto.randomUUID().slice(0, 8)}`;
        const staffDocId =
          resolvedDoctor?.legacyStaffId ??
          resolvedDoctor?.staffProfileId ??
          patient.assignedDoctorId ??
          null;
        await tx.insertTreatment({
          id,
          treatmentCode: `LHC-T-${trtSeq}`,
          patientId: patient.id,
          packageFeePaisa: feePaisa,
          discountPaisa,
          netPackagePaisa,
          startDate: parsed.data.startDate,
          expectedCompletionDate: parsed.data.expectedCompletionDate,
          assignedDoctorId: staffDocId,
          doctorId: resolvedDoctor?.id ?? patient.assignedDoctorRecordId ?? null,
          assignedDoctorName: resolvedDoctor?.name ?? patient.assignedDoctorName,
          protocolVersion,
          paymentDeadlineDate: deadlineDate,
          originalPaymentDeadlineDate: deadlineDate,
          serviceEnrollmentId: id,
          status: 'Active',
          completedSessionsCount: 0,
          totalSessionsTarget: targetSessions,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        });
        const synced = await tx.findServiceEnrollmentById(id);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'SERVICE_ENROLLMENT_CREATE',
            module: 'ServiceEnrollments',
            recordType: 'ServiceEnrollment',
            recordId: id,
            description: `Enrolled ${patient.fullName} into EECP (${targetSessions} sessions, ${synced?.enrollmentCode ?? id}).`,
            newValues: {
              serviceType: 'EECP',
              targetSessions,
              netPackagePaisa,
              paymentDeadlineDate: deadlineDate,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return synced!;
      }

      let targetSessions: number | null = null;
      if (parsed.data.serviceType === 'DETOX') {
        const requested = parsed.data.targetSessions ?? 20;
        validateDetoxTargetSessions(requested);
        targetSessions = requested;
      }

      const prefix = parsed.data.serviceType === 'DETOX' ? 'DTX' : 'DC';
      const seq = nextSequenceFromCodes(
        existingEnrollments
          .filter((se) => se.serviceType === parsed.data.serviceType)
          .map((se) => se.enrollmentCode),
        3001,
      );
      const enrollment: ServiceEnrollment = {
        id: `enr-${crypto.randomUUID().slice(0, 8)}`,
        enrollmentCode: `${prefix}-${seq}`,
        patientId: patient.id,
        serviceType: parsed.data.serviceType,
        legacyTreatmentId: null,
        assignedDoctorId: resolvedDoctor?.id ?? patient.assignedDoctorRecordId ?? null,
        legacyDoctorStaffId: resolvedDoctor?.legacyStaffId ?? resolvedDoctor?.staffProfileId ?? null,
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
        targetSessions,
        completedSessionsCount: 0,
        protocolVersion: 2,
        status: 'Active',
        notes: parsed.data.notes,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertServiceEnrollment(enrollment);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'SERVICE_ENROLLMENT_CREATE',
          module: 'ServiceEnrollments',
          recordType: 'ServiceEnrollment',
          recordId: enrollment.id,
          description: `Enrolled ${patient.fullName} into ${enrollment.serviceType} (${enrollment.enrollmentCode}).`,
          newValues: {
            enrollmentCode: enrollment.enrollmentCode,
            serviceType: enrollment.serviceType,
            targetSessions,
            netPackagePaisa,
            paymentDeadlineDate: deadlineDate,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return enrollment;
    });

    res.status(201).json({ enrollment: created });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create enrollment.' });
  }
});

router.patch('/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = serviceEnrollmentUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid enrollment update.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findServiceEnrollmentById(String(req.params.id));
      if (!existing) return { status: 404 as const, error: 'Service enrollment not found.' };

      const requiredPerm = editPermissionForService(existing.serviceType);
      if (!hasPermission(actor, requiredPerm)) {
        return {
          status: 403 as const,
          requiredPerm,
          error: `Access denied: your role (${actor.role}) does not have permission "${requiredPerm}".`,
        };
      }

      const nextStatus = parsed.data.status ?? existing.status;
      let nextTarget = existing.targetSessions;
      let completedCount = existing.completedSessionsCount;

      if (existing.serviceType === 'DETOX') {
        nextTarget = parsed.data.targetSessions ?? existing.targetSessions ?? 20;
        validateDetoxTargetSessions(nextTarget);
        const detoxSessions = await tx.listDetoxSessions(existing.id);
        const highestCompletedNum = detoxSessions
          .filter((s) => s.status === 'Completed')
          .reduce((max, s) => Math.max(max, s.sessionNumber), 0);
        if (nextTarget < highestCompletedNum || nextTarget < completedCount) {
          throw new Error(
            `Cannot reduce prescribed sessions below already completed sessions (${Math.max(highestCompletedNum, completedCount)}).`,
          );
        }
        validateDetoxCompletion({
          nextStatus,
          sessions: detoxSessions,
          targetSessions: nextTarget,
        });
      } else if (existing.serviceType === 'EECP' && existing.legacyTreatmentId) {
        const trt = await tx.findTreatmentById(existing.legacyTreatmentId);
        if (trt) {
          const sessions = await tx.listSessions(trt.id);
          const target = getTreatmentTargetSessions(trt);
          validateTreatmentCompletion({ nextStatus, sessions, targetSessions: target });
          completedCount = countCompletedProgress(sessions, target);
          await tx.updateTreatment({
            ...trt,
            status: nextStatus,
            completedSessionsCount: completedCount,
            completedAt: nextStatus === 'Completed' ? (trt.completedAt ?? new Date().toISOString()) : trt.completedAt,
            updatedAt: new Date().toISOString(),
          });
        }
      }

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
        completedAt:
          nextStatus === 'Completed'
            ? (existing.completedAt ?? now)
            : nextStatus === 'Active'
              ? null
              : existing.completedAt,
        updatedAt: now,
      };

      await tx.updateServiceEnrollment(updated);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'SERVICE_ENROLLMENT_UPDATE',
          module: 'ServiceEnrollments',
          recordType: 'ServiceEnrollment',
          recordId: existing.id,
          description: `Updated ${existing.serviceType} enrollment ${existing.enrollmentCode} (${existing.status} -> ${updated.status}).`,
          previousValues: {
            status: existing.status,
            targetSessions: existing.targetSessions,
          },
          newValues: {
            status: updated.status,
            targetSessions: updated.targetSessions,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );

      return { status: 200 as const, enrollment: updated };
    });

    if (result.status === 403) {
      await repo.appendAuditLog(
        buildAuditLog({
          user: actor,
          action: 'ACCESS_DENIED',
          module: 'ServiceEnrollments',
          recordType: 'Permission',
          recordId: result.requiredPerm ?? 'service_enrollment',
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
    res.json({ enrollment: result.enrollment });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update enrollment.' });
  }
});

router.post('/:id/extend-deadline', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = paymentDeadlineExtensionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid extension request.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  const today = getDhakaTodayIso(0);

  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findServiceEnrollmentById(String(req.params.id));
      if (!existing) return { status: 404 as const, error: 'Service enrollment not found.' };

      const ext = validatePaymentDeadlineExtension({
        actor,
        currentDeadlineDate: existing.paymentDeadlineDate,
        nextDeadlineDate: parsed.data.nextDeadlineDate,
        reason: parsed.data.reason,
      });

      const now = new Date().toISOString();
      const updated: ServiceEnrollment = {
        ...existing,
        paymentDeadlineDate: ext.nextDeadlineDate,
        originalPaymentDeadlineDate:
          existing.originalPaymentDeadlineDate || existing.paymentDeadlineDate,
        paymentDeadlineExtendedAt: now,
        paymentDeadlineExtensionReason: ext.reason,
        paymentDeadlineExtendedBy: ext.extendedBy,
        updatedAt: now,
      };
      await tx.updateServiceEnrollment(updated);

      const [payments, refunds, settings] = await Promise.all([
        tx.listPayments(),
        tx.listRefunds(),
        tx.getSettings(),
      ]);
      const verifiedPaymentsPaisa = payments
        .filter((p) => matchesEnrollmentPayment(updated, p) && p.verificationStatus === 'Verified')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const verifiedRefundsPaisa = refunds
        .filter((r) => matchesEnrollmentPayment(updated, r) && r.verificationStatus === 'Verified')
        .reduce((acc, r) => acc + r.amountPaisa, 0);

      const paymentDeadlineStatus = evaluatePaymentDeadline({
        netPackagePaisa: updated.netPackagePaisa,
        verifiedPaymentsPaisa,
        verifiedRefundsPaisa,
        startDate: updated.startDate,
        paymentDeadlineDate: updated.paymentDeadlineDate,
        originalPaymentDeadlineDate: updated.originalPaymentDeadlineDate,
        asOfDate: today,
        deadlineDays: settings.paymentDeadlineDays ?? 45,
      });

      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'PAYMENT_DEADLINE_EXTEND',
          module: 'ServiceEnrollments',
          recordType: 'ServiceEnrollment',
          recordId: existing.id,
          description: `Extended payment deadline for ${existing.enrollmentCode} from ${ext.previousDeadlineDate} to ${ext.nextDeadlineDate}.`,
          previousValues: {
            paymentDeadlineDate: ext.previousDeadlineDate,
            originalPaymentDeadlineDate: updated.originalPaymentDeadlineDate,
          },
          newValues: {
            paymentDeadlineDate: updated.paymentDeadlineDate,
            originalPaymentDeadlineDate: updated.originalPaymentDeadlineDate,
            reason: ext.reason,
          },
          success: true,
          reason: ext.reason,
          ipAddress: getClientIp(req),
        }),
      );

      return { status: 200 as const, enrollment: updated, paymentDeadlineStatus };
    });

    if (result.status !== 200) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      enrollment: result.enrollment,
      paymentDeadlineStatus: result.paymentDeadlineStatus,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to extend payment deadline.';
    if (msg.startsWith('Forbidden')) {
      await repo.appendAuditLog(
        buildAuditLog({
          user: actor,
          action: 'ACCESS_DENIED',
          module: 'ServiceEnrollments',
          recordType: 'ServiceEnrollment',
          recordId: String(req.params.id),
          description: msg,
          success: false,
          reason: msg,
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({ error: msg });
      return;
    }
    res.status(409).json({ error: msg });
  }
});

export default router;
