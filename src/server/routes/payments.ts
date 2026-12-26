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
import {
  formatDhakaDisplayDateTime,
  formatDhakaYyMmDd,
  formatReceiptNumber,
  reconcileReceiptBalances,
} from '../../shared/documentNumber.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import {
  bdtToPaisa,
  calculateRemainingBalancePaisa,
  numberToWordsBDT,
} from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import { validateConsultationPaymentCandidate } from '../../shared/serviceRules.ts';
import type {
  AppointmentServiceType,
  InstallmentPlan,
  Payment,
  ProviderSnapshot,
  Refund,
  ServiceEnrollment,
} from '../../shared/types.ts';
import { paymentCreateSchema, refundCreateSchema } from '../../shared/validation.ts';

const router = Router();

const rejectSchema = z.object({
  reason: z.string().trim().min(5, 'Rejection reason (min 5 characters) is required').max(400),
});

const installmentCreateSchema = z
  .object({
    treatmentId: z.string().nullable().optional(),
    serviceEnrollmentId: z.string().nullable().optional(),
    patientId: z.string().min(1),
    installmentNumber: z.coerce.number().int().min(1),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    amountBdt: z.coerce.number().positive(),
    notes: z.string().max(300).default(''),
  })
  .refine((data) => Boolean((data.serviceEnrollmentId && data.serviceEnrollmentId.trim()) || (data.treatmentId && data.treatmentId.trim())), {
    message: 'Provide a treatmentId or serviceEnrollmentId for the installment.',
  });

const installmentUpdateSchema = z.object({
  status: z.enum(['Pending', 'Paid', 'Overdue', 'Waived']),
  notes: z.string().max(300).optional(),
});

function matchesEnrollmentLink(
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

router.get('/', requireAuth, requirePermission('payments.view', 'Payments'), async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const serviceType = String(req.query.serviceType ?? '').trim();
    const repo = getRepository();

    const data = await repo.withTransaction(async (tx) => {
      const [
        payments,
        refunds,
        installments,
        treatments,
        serviceEnrollments,
        appointments,
        patients,
        bankProviders,
        mfsProviders,
      ] = await Promise.all([
        tx.listPayments(),
        tx.listRefunds(),
        tx.listInstallments(),
        tx.listTreatments(),
        tx.listServiceEnrollments(),
        tx.listAppointments(),
        tx.listPatients(),
        tx.listBankProviders(),
        tx.listMfsProviders(),
      ]);

      const filteredPayments = payments.filter((p) => {
        if (serviceType && serviceType !== 'ALL' && (p.serviceType ?? 'EECP') !== serviceType) {
          return false;
        }
        if (!q) return true;
        return (
          p.paymentCode.toLowerCase().includes(q) ||
          p.receiptNumber.toLowerCase().includes(q) ||
          p.externalTrxId.toLowerCase().includes(q) ||
          p.patientName.toLowerCase().includes(q) ||
          p.patientCode.toLowerCase().includes(q)
        );
      });

      const patientMap = new Map(patients.map((p) => [p.id, p]));
      const enrichedInstallments = installments.map((i) => ({
        ...i,
        patientName: patientMap.get(i.patientId)?.fullName ?? 'Unknown',
        patientCode: patientMap.get(i.patientId)?.patientCode ?? '',
      }));

      const enrichedEnrollments = serviceEnrollments.map((se) => {
        const verifiedPaid = payments
          .filter((p) => matchesEnrollmentLink(se, p) && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const verifiedRefund = refunds
          .filter((r) => matchesEnrollmentLink(se, r) && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);
        return {
          ...se,
          patientName: patientMap.get(se.patientId)?.fullName ?? 'Unknown',
          patientCode: patientMap.get(se.patientId)?.patientCode ?? '',
          verifiedPaidPaisa: verifiedPaid,
          remainingBalancePaisa: calculateRemainingBalancePaisa({
            netPackagePaisa: se.netPackagePaisa,
            verifiedPaymentsPaisa: verifiedPaid,
            verifiedRefundsPaisa: verifiedRefund,
          }),
        };
      });

      const consultations = appointments
        .filter((a) => a.appointmentType === 'Doctor Consultation')
        .map((a) => {
          const paid = payments
            .filter((p) => p.appointmentId === a.id && p.verificationStatus === 'Verified')
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const refunded = refunds
            .filter((r) => r.appointmentId === a.id && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          return {
            ...a,
            verifiedPaidPaisa: paid,
            remainingFeePaisa: calculateRemainingBalancePaisa({
              netPackagePaisa: a.consultationFeePaisa ?? 0,
              verifiedPaymentsPaisa: paid,
              verifiedRefundsPaisa: refunded,
            }),
          };
        });

      return {
        payments: filteredPayments,
        refunds,
        installments: enrichedInstallments,
        treatments: treatments.map((t) => ({
          ...t,
          patientName: patientMap.get(t.patientId)?.fullName ?? 'Unknown',
          patientCode: patientMap.get(t.patientId)?.patientCode ?? '',
        })),
        serviceEnrollments: enrichedEnrollments,
        consultations,
        patients: patients.filter((p) => p.status !== 'Archived'),
        activeBanks: bankProviders.filter((b) => b.status === 'Active'),
        activeMfs: mfsProviders.filter((m) => m.status === 'Active'),
      };
    });
    res.json(data);
  } catch (err) {
    console.error('Payments list error:', err);
    res.status(500).json({ error: 'Unable to load payments.' });
  }
});

router.post('/', requireAuth, requirePermission('payments.create', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const parsed = paymentCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid payment input' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const payment = await repo.withTransaction(async (tx) => {
      const [patient, settings, allPayments, allRefunds] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.getSettings(),
        tx.listPayments(),
        tx.listRefunds(),
      ]);

      if (!patient) throw new Error('Patient not found.');

      const amountPaisa = bdtToPaisa(parsed.data.amountBdt);
      const isConsultation =
        Boolean(parsed.data.appointmentId) || parsed.data.serviceType === 'CONSULTATION';

      let resolvedServiceType: AppointmentServiceType = 'EECP';
      let resolvedTreatmentId = '';
      let resolvedEnrollmentId: string | null = null;
      let resolvedAppointmentId: string | null = null;
      let previousBalancePaisa = 0;

      if (isConsultation) {
        if (!parsed.data.appointmentId) {
          throw new Error('appointmentId is required for Doctor Consultation fee payments.');
        }
        const apt = await tx.findAppointmentById(parsed.data.appointmentId);
        if (!apt) throw new Error('Doctor Consultation appointment not found.');

        const aptPayments = allPayments.filter((p) => p.appointmentId === apt.id);
        const verifiedPaid = aptPayments
          .filter((p) => p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const pendingPaid = aptPayments
          .filter((p) => p.verificationStatus === 'Pending Verification')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const verifiedRef = allRefunds
          .filter((r) => r.appointmentId === apt.id && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);

        const check = validateConsultationPaymentCandidate({
          appointment: apt,
          patientId: patient.id,
          verifiedPaymentsPaisa: verifiedPaid,
          pendingPaymentsPaisa: pendingPaid,
          verifiedRefundsPaisa: verifiedRef,
          amountPaisa,
        });

        resolvedServiceType = 'CONSULTATION';
        resolvedAppointmentId = apt.id;
        resolvedEnrollmentId = null;
        resolvedTreatmentId = '';
        previousBalancePaisa = check.feeDueBeforePaisa;
      } else {
        const targetId = parsed.data.serviceEnrollmentId || parsed.data.treatmentId || '';
        if (!targetId) {
          throw new Error('Provide a treatmentId, serviceEnrollmentId, or appointmentId for payment.');
        }

        let enrollment = await tx.findServiceEnrollmentById(targetId);
        const treatment = await tx.findTreatmentById(parsed.data.treatmentId || targetId);
        if (!enrollment && treatment) {
          enrollment = {
            id: treatment.serviceEnrollmentId ?? treatment.id,
            enrollmentCode: treatment.treatmentCode,
            patientId: treatment.patientId,
            serviceType: 'EECP',
            legacyTreatmentId: treatment.id,
            assignedDoctorId: treatment.doctorId ?? null,
            legacyDoctorStaffId: treatment.assignedDoctorId,
            packageFeePaisa: treatment.packageFeePaisa,
            discountPaisa: treatment.discountPaisa,
            netPackagePaisa: treatment.netPackagePaisa,
            startDate: treatment.startDate,
            expectedCompletionDate: treatment.expectedCompletionDate,
            paymentDeadlineDate: treatment.paymentDeadlineDate ?? treatment.startDate,
            originalPaymentDeadlineDate: treatment.originalPaymentDeadlineDate ?? treatment.startDate,
            paymentDeadlineExtendedAt: null,
            paymentDeadlineExtensionReason: '',
            paymentDeadlineExtendedBy: null,
            targetSessions: treatment.totalSessionsTarget,
            completedSessionsCount: treatment.completedSessionsCount,
            protocolVersion: treatment.protocolVersion ?? 1,
            status: treatment.status,
            notes: '',
            completedAt: treatment.completedAt,
            createdAt: treatment.createdAt,
            updatedAt: treatment.updatedAt,
          };
        }

        if (!enrollment || enrollment.patientId !== patient.id) {
          throw new Error('Service enrollment or treatment package does not belong to the selected patient.');
        }

        const verifiedPaidBefore = allPayments
          .filter((p) => matchesEnrollmentLink(enrollment!, p) && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const verifiedRefundsBefore = allRefunds
          .filter((r) => matchesEnrollmentLink(enrollment!, r) && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);

        previousBalancePaisa = calculateRemainingBalancePaisa({
          netPackagePaisa: enrollment.netPackagePaisa,
          verifiedPaymentsPaisa: verifiedPaidBefore,
          verifiedRefundsPaisa: verifiedRefundsBefore,
        });

        if (amountPaisa > previousBalancePaisa) {
          throw new Error(
            `Payment amount exceeds remaining verified balance (max payable: ৳${(previousBalancePaisa / 100).toLocaleString('en-US')}). Advance credit is not enabled.`,
          );
        }

        resolvedServiceType = enrollment.serviceType;
        resolvedEnrollmentId = enrollment.id;
        resolvedTreatmentId = enrollment.legacyTreatmentId ?? '';
      }

      const isCash = parsed.data.paymentMethod === 'Cash';
      const isMfsOrBank =
        parsed.data.paymentMethod === 'bKash/MFS' ||
        parsed.data.paymentMethod === 'Nagad/MFS' ||
        parsed.data.paymentMethod === 'Bank Transfer';

      let providerSnapshot: ProviderSnapshot | null = null;
      let providerType: 'Bank' | 'MFS' | null = null;
      let providerId: string | null = null;
      let externalTrxId = 'N/A — Cash Payment';

      if (isCash) {
        externalTrxId = 'N/A — Cash Payment';
      } else {
        const trimmedTrx = parsed.data.externalTrxId.trim();
        if (isMfsOrBank && !trimmedTrx) {
          throw new Error('External Transaction ID (TrxID) is mandatory for MFS and Bank Transfer payments.');
        }
        externalTrxId = trimmedTrx || 'POS-REF';

        if (parsed.data.paymentMethod === 'Bank Transfer') {
          if (!parsed.data.providerId) throw new Error('Select an active Bank account.');
          const bank = await tx.findBankProviderById(parsed.data.providerId);
          if (!bank || bank.status !== 'Active') {
            throw new Error('Selected Bank account is not active.');
          }
          providerType = 'Bank';
          providerId = bank.id;
          providerSnapshot = {
            providerType: 'Bank',
            providerId: bank.id,
            providerName: bank.bankName,
            accountName: bank.accountName,
            maskedAccountNumber: bank.maskedAccountNumber,
            branchOrType: bank.branch,
          };
        } else if (
          parsed.data.paymentMethod === 'bKash/MFS' ||
          parsed.data.paymentMethod === 'Nagad/MFS'
        ) {
          if (!parsed.data.providerId) throw new Error('Select an active MFS provider.');
          const mfs = await tx.findMfsProviderById(parsed.data.providerId);
          if (!mfs || mfs.status !== 'Active') {
            throw new Error('Selected MFS provider is not active.');
          }
          providerType = 'MFS';
          providerId = mfs.id;
          providerSnapshot = {
            providerType: 'MFS',
            providerId: mfs.id,
            providerName: mfs.providerName,
            accountName: mfs.accountName,
            maskedAccountNumber: mfs.maskedAccountNumber,
            branchOrType: mfs.accountType,
          };
        }

        // Duplicate Provider + TrxID detection across Pending, Verified, and Rejected
        if (settings.enforceDuplicateTrxIdCheck && providerId) {
          const dup = allPayments.find(
            (p) =>
              p.providerId === providerId &&
              p.providerType === providerType &&
              p.externalTrxId.toUpperCase() === externalTrxId.toUpperCase(),
          );
          if (dup) {
            throw new Error(
              `Duplicate External TrxID "${externalTrxId}" already exists on ${dup.paymentCode} (${dup.verificationStatus}).`,
            );
          }
        }
      }

      const autoConfirmCash =
        isCash && Boolean(parsed.data.confirmCashImmediately) && hasPermission(actor, 'payments.verify');

      const verificationStatus = autoConfirmCash ? 'Verified' : 'Pending Verification';
      const remainingAfter = autoConfirmCash
        ? previousBalancePaisa - amountPaisa
        : previousBalancePaisa;

      const reconciliation = reconcileReceiptBalances({
        previousBalancePaisa,
        amountPaisa,
        reportedRemainingPaisa: remainingAfter,
        isVerified: autoConfirmCash,
      });
      if (!reconciliation.isReconciled) {
        throw new Error('Payment balance reconciliation failed before saving receipt.');
      }

      const now = new Date().toISOString();
      const yyMmDd = formatDhakaYyMmDd(now);
      const dailySerial = await tx.nextDailyDocumentSerial('RECEIPT', yyMmDd);
      const seq = nextSequenceFromCodes(allPayments.map((p) => p.paymentCode));
      const receiptNumber = formatReceiptNumber({
        prefix: settings.receiptPrefix,
        yyMmDd,
        dailySerial,
        staffCode: actor.userCode,
      });

      let referringDoctorName = '';
      if (resolvedAppointmentId) {
        const apt = await tx.findAppointmentById(resolvedAppointmentId);
        if (apt?.doctorName) referringDoctorName = apt.doctorName;
      }
      if (!referringDoctorName && patient.assignedDoctorName) {
        referringDoctorName = patient.assignedDoctorName;
      } else if (
        !referringDoctorName &&
        patient.referralSource &&
        patient.referralSource.toLowerCase() !== 'direct walk-in'
      ) {
        referringDoctorName = patient.referralSource;
      }

      const created: Payment = {
        id: `pay-${crypto.randomUUID().slice(0, 8)}`,
        paymentCode: `PAY-${String(seq).padStart(4, '0')}`,
        receiptNumber,
        patientId: patient.id,
        patientCode: patient.patientCode,
        patientName: patient.fullName,
        treatmentId: resolvedTreatmentId,
        serviceEnrollmentId: resolvedEnrollmentId,
        serviceType: resolvedServiceType,
        appointmentId: resolvedAppointmentId,
        paymentDatetime: parsed.data.paymentDatetime,
        amountPaisa,
        paymentMethod: parsed.data.paymentMethod,
        providerType,
        providerId,
        providerSnapshot,
        externalTrxId,
        maskedSenderAccount: isCash ? '' : parsed.data.maskedSenderAccount,
        previousBalancePaisa,
        remainingBalanceSnapshotPaisa: remainingAfter,
        receivedById: actor.id,
        receivedByName: actor.name,
        receivedByCode: actor.userCode,
        referringDoctorName,
        printCount: 0,
        lastPrintedAt: null,
        verificationStatus: verificationStatus as 'Verified' | 'Pending Verification',
        verifiedById: autoConfirmCash ? actor.id : null,
        verifiedByName: autoConfirmCash ? actor.name : null,
        verifiedAt: autoConfirmCash ? now : null,
        rejectionReason: '',
        remarks: parsed.data.remarks,
        createdAt: now,
      };

      await tx.insertPayment(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: autoConfirmCash ? 'PAYMENT_CREATE_AND_VERIFY_CASH' : 'PAYMENT_CREATE',
          module: 'Payments',
          recordType: 'Payment',
          recordId: created.id,
          description: `Recorded ${created.paymentMethod} ${resolvedServiceType} payment ${created.paymentCode} (${created.receiptNumber}) for ${patient.fullName}, status: ${created.verificationStatus}.`,
          newValues: {
            paymentCode: created.paymentCode,
            receiptNumber: created.receiptNumber,
            serviceType: created.serviceType,
            serviceEnrollmentId: created.serviceEnrollmentId,
            appointmentId: created.appointmentId,
            amountPaisa: created.amountPaisa,
            previousBalancePaisa: created.previousBalancePaisa,
            remainingBalanceSnapshotPaisa: created.remainingBalanceSnapshotPaisa,
            verificationStatus: created.verificationStatus,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return created;
    });
    res.status(201).json({ payment });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to record payment.' });
  }
});

router.post('/:id/verify', requireAuth, requirePermission('payments.verify', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const updated = await repo.withTransaction(async (tx) => {
      const pay = await tx.findPaymentById(String(req.params.id));
      if (!pay) throw new Error('Payment not found.');
      if (pay.verificationStatus === 'Verified') {
        throw new Error('Payment is already Verified.');
      }
      if (pay.verificationStatus === 'Rejected') {
        throw new Error('Rejected payments cannot be verified directly. Create a new payment entry instead.');
      }

      const [allPayments, allRefunds] = await Promise.all([tx.listPayments(), tx.listRefunds()]);

      let prevBalance = 0;
      if (pay.serviceType === 'CONSULTATION' || pay.appointmentId) {
        const apt = pay.appointmentId ? await tx.findAppointmentById(pay.appointmentId) : null;
        if (!apt) throw new Error('Associated Doctor Consultation appointment not found.');
        const verifiedPaidBefore = allPayments
          .filter((p) => p.appointmentId === apt.id && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const verifiedRefundsBefore = allRefunds
          .filter((r) => r.appointmentId === apt.id && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);
        prevBalance = calculateRemainingBalancePaisa({
          netPackagePaisa: apt.consultationFeePaisa ?? 0,
          verifiedPaymentsPaisa: verifiedPaidBefore,
          verifiedRefundsPaisa: verifiedRefundsBefore,
        });
      } else {
        const enrollment = pay.serviceEnrollmentId
          ? await tx.findServiceEnrollmentById(pay.serviceEnrollmentId)
          : null;
        const treatment = pay.treatmentId ? await tx.findTreatmentById(pay.treatmentId) : null;
        const netPackagePaisa = enrollment?.netPackagePaisa ?? treatment?.netPackagePaisa;
        if (netPackagePaisa === undefined) {
          throw new Error('Associated service enrollment or treatment package not found.');
        }

        const linkRef: Pick<ServiceEnrollment, 'id' | 'legacyTreatmentId'> = {
          id: enrollment?.id ?? pay.serviceEnrollmentId ?? pay.treatmentId,
          legacyTreatmentId: enrollment?.legacyTreatmentId ?? (pay.treatmentId || null),
        };
        const verifiedPaidBefore = allPayments
          .filter((p) => matchesEnrollmentLink(linkRef, p) && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const verifiedRefundsBefore = allRefunds
          .filter((r) => matchesEnrollmentLink(linkRef, r) && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);

        prevBalance = calculateRemainingBalancePaisa({
          netPackagePaisa,
          verifiedPaymentsPaisa: verifiedPaidBefore,
          verifiedRefundsPaisa: verifiedRefundsBefore,
        });
      }

      if (pay.amountPaisa > prevBalance) {
        throw new Error(
          `Cannot verify payment: amount exceeds current remaining balance (৳${(prevBalance / 100).toLocaleString('en-US')}). Reject this entry and record the corrected amount.`,
        );
      }

      const remainingAfter = prevBalance - pay.amountPaisa;
      const reconciliation = reconcileReceiptBalances({
        previousBalancePaisa: prevBalance,
        amountPaisa: pay.amountPaisa,
        reportedRemainingPaisa: remainingAfter,
        isVerified: true,
      });
      if (!reconciliation.isReconciled) {
        throw new Error('Balance reconciliation check failed while verifying payment.');
      }

      const next: Payment = {
        ...pay,
        previousBalancePaisa: prevBalance,
        remainingBalanceSnapshotPaisa: remainingAfter,
        verificationStatus: 'Verified',
        verifiedById: actor.id,
        verifiedByName: actor.name,
        verifiedAt: new Date().toISOString(),
      };

      await tx.updatePayment(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'PAYMENT_VERIFY',
          module: 'Payments',
          recordType: 'Payment',
          recordId: pay.id,
          description: `Verified payment ${pay.paymentCode} (${pay.receiptNumber}) for ${pay.patientName}.`,
          previousValues: { verificationStatus: pay.verificationStatus },
          newValues: {
            verificationStatus: 'Verified',
            remainingBalanceSnapshotPaisa: next.remainingBalanceSnapshotPaisa,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ payment: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to verify payment.' });
  }
});

router.post('/:id/reject', requireAuth, requirePermission('payments.verify', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const parsed = rejectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Rejection reason required.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const updated = await repo.withTransaction(async (tx) => {
      const pay = await tx.findPaymentById(String(req.params.id));
      if (!pay) throw new Error('Payment not found.');
      if (pay.verificationStatus !== 'Pending Verification') {
        throw new Error(`Only Pending Verification payments can be rejected (current: ${pay.verificationStatus}).`);
      }

      const next: Payment = {
        ...pay,
        verificationStatus: 'Rejected',
        verifiedById: actor.id,
        verifiedByName: actor.name,
        verifiedAt: new Date().toISOString(),
        rejectionReason: parsed.data.reason,
      };
      await tx.updatePayment(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'PAYMENT_REJECT',
          module: 'Payments',
          recordType: 'Payment',
          recordId: pay.id,
          description: `Rejected payment ${pay.paymentCode} (${pay.patientName}).`,
          previousValues: { verificationStatus: pay.verificationStatus },
          newValues: { verificationStatus: 'Rejected', rejectionReason: parsed.data.reason },
          success: true,
          reason: parsed.data.reason,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ payment: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to reject payment.' });
  }
});

router.get('/:id/receipt', requireAuth, requirePermission('payments.view', 'Payments'), async (req, res) => {
  try {
    const repo = getRepository();
    const receipt = await repo.withTransaction(async (tx) => {
      const pay = await tx.findPaymentById(String(req.params.id));
      if (!pay) return null;
      const [settings, patient, receivedByUser] = await Promise.all([
        tx.getSettings(),
        tx.findPatientById(pay.patientId),
        tx.findUserById(pay.receivedById),
      ]);

      const isVerified = pay.verificationStatus === 'Verified';
      const reconciliation = reconcileReceiptBalances({
        previousBalancePaisa: pay.previousBalancePaisa,
        amountPaisa: pay.amountPaisa,
        reportedRemainingPaisa: pay.remainingBalanceSnapshotPaisa,
        isVerified,
      });
      const dt = formatDhakaDisplayDateTime(pay.paymentDatetime);
      const printCount = pay.printCount ?? 0;
      const referringDoctor =
        pay.referringDoctorName ||
        patient?.assignedDoctorName ||
        (patient?.referralSource && patient.referralSource.toLowerCase() !== 'direct walk-in'
          ? patient.referralSource
          : '');

      // Physical cash-only Money Receipt payload — intentionally omits bKash/Nagad/MFS/External TrxID fields.
      return {
        paymentId: pay.id,
        clinicName: settings.clinicName,
        clinicAddress: settings.address,
        clinicPhone: settings.phone,
        clinicEmail: settings.email,
        logoUrl: settings.logoUrl ?? '',
        receiptHeaderSubtitle:
          settings.receiptHeaderSubtitle ?? 'Non-Invasive Cardiology & EECP Center',
        receiptFooterText:
          settings.receiptFooterText ??
          'Thank you for your payment. Please keep this official cash receipt for your records.',
        receiptSignatureLabel:
          settings.receiptSignatureLabel ?? 'Authorized Signature & Seal',
        defaultPrintMode: settings.defaultPrintMode ?? 'a4-dual',
        currencySymbol: settings.currencySymbol,
        receiptNumber: pay.receiptNumber,
        paymentCode: pay.paymentCode,
        patientName: pay.patientName,
        patientCode: pay.patientCode,
        patientPhone: patient?.phone ?? '',
        patientAge: patient?.age ?? null,
        patientGender: patient?.gender ?? '',
        referringDoctorName: referringDoctor,
        serviceEnrollmentId: pay.serviceEnrollmentId ?? null,
        serviceType: pay.serviceType ?? 'EECP',
        paymentDatetime: pay.paymentDatetime,
        paymentDate: dt.date,
        paymentTime: dt.time,
        amountPaisa: pay.amountPaisa,
        cashPaidTodayPaisa: reconciliation.cashPaidTodayPaisa,
        amountInWords: numberToWordsBDT(pay.amountPaisa),
        previousBalancePaisa: reconciliation.previousBalancePaisa,
        remainingBalancePaisa: reconciliation.remainingDuePaisa,
        isReconciled: reconciliation.isReconciled,
        paymentBadge: reconciliation.paymentBadge,
        verificationStatus: pay.verificationStatus,
        receivedByName: pay.receivedByName,
        receivedByStaffId: pay.receivedByCode ?? receivedByUser?.userCode ?? '—',
        printCount,
        isReprint: printCount > 0,
        lastPrintedAt: pay.lastPrintedAt ?? null,
      };
    });
    if (!receipt) {
      res.status(404).json({ error: 'Receipt not found.' });
      return;
    }
    res.json({ receipt });
  } catch (err) {
    console.error('Receipt error:', err);
    res.status(500).json({ error: 'Unable to generate receipt.' });
  }
});

router.post('/:id/print', requireAuth, requirePermission('payments.view', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const result = await repo.withTransaction(async (tx) => {
      const nowIso = new Date().toISOString();
      const recorded = await tx.recordPaymentPrint(String(req.params.id), nowIso);
      if (!recorded) return null;
      const isReprint = recorded.previousPrintCount > 0;
      const printCount = recorded.payment.printCount ?? recorded.previousPrintCount + 1;
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: isReprint ? 'RECEIPT_REPRINT' : 'RECEIPT_PRINT',
          module: 'Payments',
          recordType: 'Payment',
          recordId: recorded.payment.id,
          description: `${isReprint ? 'Reprinted' : 'Printed'} official cash receipt ${recorded.payment.receiptNumber} (copy #${printCount}).`,
          newValues: {
            receiptNumber: recorded.payment.receiptNumber,
            printCount,
            printLabel: isReprint ? 'REPRINT' : 'ORIGINAL',
            printedMode: req.body?.printMode === 'a5-single' ? 'a5-single' : 'a4-dual',
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return {
        receiptNumber: recorded.payment.receiptNumber,
        printCount,
        isReprint,
        printedAt: nowIso,
      };
    });
    if (!result) {
      res.status(404).json({ error: 'Receipt not found.' });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('Receipt print log error:', err);
    res.status(500).json({ error: 'Unable to record receipt print event.' });
  }
});

router.post('/installments', requireAuth, requirePermission('payments.create', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const parsed = installmentCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid installment' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const ins = await repo.withTransaction(async (tx) => {
      const targetId = parsed.data.serviceEnrollmentId || parsed.data.treatmentId || '';
      const [patient, enrollment, treatment] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        targetId ? tx.findServiceEnrollmentById(targetId) : Promise.resolve(null),
        parsed.data.treatmentId || targetId
          ? tx.findTreatmentById(parsed.data.treatmentId || targetId)
          : Promise.resolve(null),
      ]);

      const ownerPatientId = enrollment?.patientId ?? treatment?.patientId;
      if (!patient || (!enrollment && !treatment) || ownerPatientId !== patient.id) {
        throw new Error('Invalid patient or service enrollment/treatment reference for installment.');
      }

      const created: InstallmentPlan = {
        id: `ins-${crypto.randomUUID().slice(0, 8)}`,
        treatmentId: enrollment?.legacyTreatmentId ?? treatment?.id ?? '',
        serviceEnrollmentId: enrollment?.id ?? treatment?.serviceEnrollmentId ?? treatment?.id ?? null,
        patientId: parsed.data.patientId,
        installmentNumber: parsed.data.installmentNumber,
        dueDate: parsed.data.dueDate,
        amountPaisa: bdtToPaisa(parsed.data.amountBdt),
        status: 'Pending',
        notes: parsed.data.notes,
      };
      await tx.insertInstallment(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'INSTALLMENT_CREATE',
          module: 'Payments',
          recordType: 'InstallmentPlan',
          recordId: created.id,
          description: `Added installment #${created.installmentNumber} due ${created.dueDate}.`,
          newValues: {
            amountPaisa: created.amountPaisa,
            dueDate: created.dueDate,
            serviceEnrollmentId: created.serviceEnrollmentId,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return created;
    });
    res.status(201).json({ installment: ins });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create installment.' });
  }
});

router.patch('/installments/:id', requireAuth, requirePermission('payments.create', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const parsed = installmentUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid installment status update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findInstallmentById(String(req.params.id));
      if (!existing) throw new Error('Installment schedule entry not found.');
      const next = {
        ...existing,
        status: parsed.data.status,
        notes: parsed.data.notes ?? existing.notes,
      };
      await tx.updateInstallment(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'INSTALLMENT_UPDATE',
          module: 'Payments',
          recordType: 'InstallmentPlan',
          recordId: existing.id,
          description: `Updated installment #${existing.installmentNumber} status from ${existing.status} to ${next.status}.`,
          previousValues: { status: existing.status, notes: existing.notes },
          newValues: { status: next.status, notes: next.notes },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ installment: updated });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Unable to update installment.' });
  }
});

router.post('/refunds', requireAuth, requirePermission('payments.refund', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const parsed = refundCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid refund input' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const refund = await repo.withTransaction(async (tx) => {
      const [patient, allPayments, allRefunds] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.listPayments(),
        tx.listRefunds(),
      ]);
      if (!patient) throw new Error('Invalid patient reference.');

      const isConsultation =
        Boolean(parsed.data.appointmentId) || parsed.data.serviceType === 'CONSULTATION';

      let resolvedServiceType: AppointmentServiceType = 'EECP';
      let resolvedTreatmentId = '';
      let resolvedEnrollmentId: string | null = null;
      let resolvedAppointmentId: string | null = null;
      let verifiedPaidPaisa = 0;
      let committedRefundsPaisa = 0;

      if (isConsultation) {
        if (!parsed.data.appointmentId) {
          throw new Error('appointmentId is required for Doctor Consultation refunds.');
        }
        const apt = await tx.findAppointmentById(parsed.data.appointmentId);
        if (!apt || apt.patientId !== patient.id) {
          throw new Error('Invalid Doctor Consultation appointment reference.');
        }
        if (parsed.data.paymentId) {
          const linkedPayment = await tx.findPaymentById(parsed.data.paymentId);
          if (
            !linkedPayment ||
            linkedPayment.appointmentId !== apt.id ||
            linkedPayment.patientId !== patient.id ||
            linkedPayment.verificationStatus !== 'Verified'
          ) {
            throw new Error('Referenced payment must be a Verified payment belonging to this consultation.');
          }
        }
        resolvedServiceType = 'CONSULTATION';
        resolvedAppointmentId = apt.id;
        verifiedPaidPaisa = allPayments
          .filter((p) => p.appointmentId === apt.id && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        committedRefundsPaisa = allRefunds
          .filter(
            (r) =>
              r.appointmentId === apt.id &&
              (r.verificationStatus === 'Verified' || r.verificationStatus === 'Pending Verification'),
          )
          .reduce((acc, r) => acc + r.amountPaisa, 0);
      } else {
        const targetId = parsed.data.serviceEnrollmentId || parsed.data.treatmentId || '';
        if (!targetId) {
          throw new Error('Provide a treatmentId, serviceEnrollmentId, or appointmentId for refund.');
        }
        const enrollment = await tx.findServiceEnrollmentById(targetId);
        const treatment = await tx.findTreatmentById(parsed.data.treatmentId || targetId);
        const ownerPatientId = enrollment?.patientId ?? treatment?.patientId;
        if ((!enrollment && !treatment) || ownerPatientId !== patient.id) {
          throw new Error('Invalid patient or service enrollment/treatment reference.');
        }

        const linkRef: Pick<ServiceEnrollment, 'id' | 'legacyTreatmentId'> = {
          id: enrollment?.id ?? treatment!.id,
          legacyTreatmentId: enrollment?.legacyTreatmentId ?? treatment?.id ?? null,
        };

        if (parsed.data.paymentId) {
          const linkedPayment = await tx.findPaymentById(parsed.data.paymentId);
          if (
            !linkedPayment ||
            !matchesEnrollmentLink(linkRef, linkedPayment) ||
            linkedPayment.patientId !== patient.id ||
            linkedPayment.verificationStatus !== 'Verified'
          ) {
            throw new Error('Referenced payment must be a Verified payment belonging to this service enrollment.');
          }
        }

        resolvedServiceType = enrollment?.serviceType ?? 'EECP';
        resolvedEnrollmentId = linkRef.id;
        resolvedTreatmentId = linkRef.legacyTreatmentId ?? '';

        verifiedPaidPaisa = allPayments
          .filter((p) => matchesEnrollmentLink(linkRef, p) && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        committedRefundsPaisa = allRefunds
          .filter(
            (r) =>
              matchesEnrollmentLink(linkRef, r) &&
              (r.verificationStatus === 'Verified' || r.verificationStatus === 'Pending Verification'),
          )
          .reduce((acc, r) => acc + r.amountPaisa, 0);
      }

      const amountPaisa = bdtToPaisa(parsed.data.amountBdt);
      const maxRefundablePaisa = Math.max(0, verifiedPaidPaisa - committedRefundsPaisa);
      if (amountPaisa > maxRefundablePaisa) {
        throw new Error(
          `Refund amount exceeds refundable verified balance (max refundable: ৳${(maxRefundablePaisa / 100).toLocaleString('en-US')}).`,
        );
      }

      const refSeq = nextSequenceFromCodes(allRefunds.map((r) => r.refundCode));
      const created: Refund = {
        id: `ref-${crypto.randomUUID().slice(0, 8)}`,
        refundCode: `REF-${String(refSeq).padStart(4, '0')}`,
        patientId: patient.id,
        patientCode: patient.patientCode,
        patientName: patient.fullName,
        treatmentId: resolvedTreatmentId,
        serviceEnrollmentId: resolvedEnrollmentId,
        serviceType: resolvedServiceType,
        appointmentId: resolvedAppointmentId,
        paymentId: parsed.data.paymentId ?? null,
        refundDate: parsed.data.refundDate,
        amountPaisa,
        refundMethod: parsed.data.refundMethod,
        reason: parsed.data.reason,
        verificationStatus: 'Pending Verification',
        verifiedById: null,
        verifiedByName: null,
        verifiedAt: null,
        createdById: actor.id,
        createdByName: actor.name,
        createdAt: new Date().toISOString(),
      };
      await tx.insertRefund(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'REFUND_CREATE',
          module: 'Payments',
          recordType: 'Refund',
          recordId: created.id,
          description: `Recorded ${resolvedServiceType} refund request ${created.refundCode} for ${patient.fullName}.`,
          newValues: {
            amountPaisa: created.amountPaisa,
            serviceType: created.serviceType,
            serviceEnrollmentId: created.serviceEnrollmentId,
            appointmentId: created.appointmentId,
            reason: created.reason,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return created;
    });
    res.status(201).json({ refund });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to create refund.' });
  }
});

router.post('/refunds/:id/verify', requireAuth, requirePermission('payments.verify', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const ref = await tx.findRefundById(String(req.params.id));
      if (!ref) throw new Error('Refund not found.');
      if (ref.verificationStatus !== 'Pending Verification') {
        throw new Error('Refund is already processed.');
      }
      const next: Refund = {
        ...ref,
        verificationStatus: 'Verified',
        verifiedById: actor.id,
        verifiedByName: actor.name,
        verifiedAt: new Date().toISOString(),
      };
      await tx.updateRefund(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'REFUND_VERIFY',
          module: 'Payments',
          recordType: 'Refund',
          recordId: ref.id,
          description: `Verified refund ${ref.refundCode} for ${ref.patientName}.`,
          previousValues: { verificationStatus: ref.verificationStatus },
          newValues: { verificationStatus: 'Verified' },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ refund: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to verify refund.' });
  }
});

router.post('/refunds/:id/reject', requireAuth, requirePermission('payments.verify', 'Payments'), async (req: AuthenticatedRequest, res) => {
  const parsed = rejectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Rejection reason required.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const ref = await tx.findRefundById(String(req.params.id));
      if (!ref) throw new Error('Refund not found.');
      if (ref.verificationStatus !== 'Pending Verification') {
        throw new Error(`Only Pending Verification refunds can be rejected (current: ${ref.verificationStatus}).`);
      }
      const next: Refund = {
        ...ref,
        verificationStatus: 'Rejected',
        verifiedById: actor.id,
        verifiedByName: actor.name,
        verifiedAt: new Date().toISOString(),
      };
      await tx.updateRefund(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'REFUND_REJECT',
          module: 'Payments',
          recordType: 'Refund',
          recordId: ref.id,
          description: `Rejected refund ${ref.refundCode} for ${ref.patientName}.`,
          previousValues: { verificationStatus: ref.verificationStatus },
          newValues: { verificationStatus: 'Rejected', rejectionReason: parsed.data.reason },
          success: true,
          reason: parsed.data.reason,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ refund: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to reject refund.' });
  }
});

export default router;
