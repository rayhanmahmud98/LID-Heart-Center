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
import { getDhakaYear, nextSequenceFromCodes } from '../../shared/date.ts';
import {
  bdtToPaisa,
  calculateRemainingBalancePaisa,
  numberToWordsBDT,
} from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import type { ProviderSnapshot } from '../../shared/types.ts';
import { paymentCreateSchema, refundCreateSchema } from '../../shared/validation.ts';

const router = Router();

const rejectSchema = z.object({
  reason: z.string().trim().min(5, 'Rejection reason (min 5 characters) is required').max(400),
});

const installmentCreateSchema = z.object({
  treatmentId: z.string().min(1),
  patientId: z.string().min(1),
  installmentNumber: z.coerce.number().int().min(1),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountBdt: z.coerce.number().positive(),
  notes: z.string().max(300).default(''),
});

const installmentUpdateSchema = z.object({
  status: z.enum(['Pending', 'Paid', 'Overdue', 'Waived']),
  notes: z.string().max(300).optional(),
});

router.get('/', requireAuth, requirePermission('payments.view', 'Payments'), async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const repo = getRepository();

    const data = await repo.withTransaction(async (tx) => {
      const [payments, refunds, installments, treatments, patients, bankProviders, mfsProviders] =
        await Promise.all([
          tx.listPayments(),
          tx.listRefunds(),
          tx.listInstallments(),
          tx.listTreatments(),
          tx.listPatients(),
          tx.listBankProviders(),
          tx.listMfsProviders(),
        ]);

      const filteredPayments = q
        ? payments.filter(
            (p) =>
              p.paymentCode.toLowerCase().includes(q) ||
              p.receiptNumber.toLowerCase().includes(q) ||
              p.externalTrxId.toLowerCase().includes(q) ||
              p.patientName.toLowerCase().includes(q) ||
              p.patientCode.toLowerCase().includes(q),
          )
        : payments;

      const patientMap = new Map(patients.map((p) => [p.id, p]));
      const enrichedInstallments = installments.map((i) => ({
        ...i,
        patientName: patientMap.get(i.patientId)?.fullName ?? 'Unknown',
        patientCode: patientMap.get(i.patientId)?.patientCode ?? '',
      }));

      return {
        payments: filteredPayments,
        refunds,
        installments: enrichedInstallments,
        treatments: treatments.map((t) => ({
          ...t,
          patientName: patientMap.get(t.patientId)?.fullName ?? 'Unknown',
          patientCode: patientMap.get(t.patientId)?.patientCode ?? '',
        })),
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
      const [patient, treatment, settings, allPayments, allRefunds] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.findTreatmentById(parsed.data.treatmentId),
        tx.getSettings(),
        tx.listPayments(),
        tx.listRefunds(),
      ]);

      if (!patient) throw new Error('Patient not found.');
      if (!treatment || treatment.patientId !== patient.id) {
        throw new Error('Treatment package does not belong to the selected patient.');
      }

      const amountPaisa = bdtToPaisa(parsed.data.amountBdt);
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

      const verifiedPaidBefore = allPayments
        .filter((p) => p.treatmentId === treatment.id && p.verificationStatus === 'Verified')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const verifiedRefundsBefore = allRefunds
        .filter((r) => r.treatmentId === treatment.id && r.verificationStatus === 'Verified')
        .reduce((acc, r) => acc + r.amountPaisa, 0);

      const previousBalancePaisa = calculateRemainingBalancePaisa({
        netPackagePaisa: treatment.netPackagePaisa,
        verifiedPaymentsPaisa: verifiedPaidBefore,
        verifiedRefundsPaisa: verifiedRefundsBefore,
      });

      const autoConfirmCash =
        isCash && Boolean(parsed.data.confirmCashImmediately) && hasPermission(actor, 'payments.verify');

      const verificationStatus = autoConfirmCash ? 'Verified' : 'Pending Verification';
      const remainingAfter = autoConfirmCash
        ? previousBalancePaisa - amountPaisa
        : previousBalancePaisa;

      const now = new Date().toISOString();
      const seq = nextSequenceFromCodes(allPayments.map((p) => p.paymentCode));
      const rcpSeq = nextSequenceFromCodes(allPayments.map((p) => p.receiptNumber));
      const created = {
        id: `pay-${crypto.randomUUID().slice(0, 8)}`,
        paymentCode: `PAY-${String(seq).padStart(4, '0')}`,
        receiptNumber: `${settings.receiptPrefix}-${getDhakaYear()}-${String(rcpSeq).padStart(4, '0')}`,
        patientId: patient.id,
        patientCode: patient.patientCode,
        patientName: patient.fullName,
        treatmentId: treatment.id,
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
          description: `Recorded ${created.paymentMethod} payment ${created.paymentCode} (${created.receiptNumber}) for ${patient.fullName}, status: ${created.verificationStatus}.`,
          newValues: {
            paymentCode: created.paymentCode,
            amountPaisa: created.amountPaisa,
            externalTrxId: created.externalTrxId,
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

      const [treatment, allPayments, allRefunds] = await Promise.all([
        tx.findTreatmentById(pay.treatmentId),
        tx.listPayments(),
        tx.listRefunds(),
      ]);
      if (!treatment) throw new Error('Associated treatment package not found.');

      const verifiedPaidBefore = allPayments
        .filter((p) => p.treatmentId === treatment.id && p.verificationStatus === 'Verified')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const verifiedRefundsBefore = allRefunds
        .filter((r) => r.treatmentId === treatment.id && r.verificationStatus === 'Verified')
        .reduce((acc, r) => acc + r.amountPaisa, 0);

      const prevBalance = calculateRemainingBalancePaisa({
        netPackagePaisa: treatment.netPackagePaisa,
        verifiedPaymentsPaisa: verifiedPaidBefore,
        verifiedRefundsPaisa: verifiedRefundsBefore,
      });

      const next = {
        ...pay,
        previousBalancePaisa: prevBalance,
        remainingBalanceSnapshotPaisa: prevBalance - pay.amountPaisa,
        verificationStatus: 'Verified' as const,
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

      const next = {
        ...pay,
        verificationStatus: 'Rejected' as const,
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
      const [settings, patient] = await Promise.all([
        tx.getSettings(),
        tx.findPatientById(pay.patientId),
      ]);
      return {
        clinicName: settings.clinicName,
        clinicAddress: settings.address,
        clinicPhone: settings.phone,
        receiptNumber: pay.receiptNumber,
        paymentCode: pay.paymentCode,
        patientName: pay.patientName,
        patientCode: pay.patientCode,
        patientPhone: patient?.phone ?? '',
        paymentDatetime: pay.paymentDatetime,
        amountPaisa: pay.amountPaisa,
        amountInWords: numberToWordsBDT(pay.amountPaisa),
        paymentMethod: pay.paymentMethod,
        providerName: pay.providerSnapshot?.providerName ?? (pay.paymentMethod === 'Cash' ? 'Cash Counter' : pay.paymentMethod),
        externalTrxId: pay.externalTrxId,
        maskedSenderAccount: pay.maskedSenderAccount || 'N/A',
        previousBalancePaisa: pay.previousBalancePaisa,
        remainingBalancePaisa: pay.remainingBalanceSnapshotPaisa,
        verificationStatus: pay.verificationStatus,
        receivedByName: pay.receivedByName,
        verifiedByName: pay.verifiedByName,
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
      const [patient, treatment] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.findTreatmentById(parsed.data.treatmentId),
      ]);
      if (!patient || !treatment || treatment.patientId !== patient.id) {
        throw new Error('Invalid patient or treatment reference for installment.');
      }
      const created = {
        id: `ins-${crypto.randomUUID().slice(0, 8)}`,
        treatmentId: parsed.data.treatmentId,
        patientId: parsed.data.patientId,
        installmentNumber: parsed.data.installmentNumber,
        dueDate: parsed.data.dueDate,
        amountPaisa: bdtToPaisa(parsed.data.amountBdt),
        status: 'Pending' as const,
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
          newValues: { amountPaisa: created.amountPaisa, dueDate: created.dueDate },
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
      const [patient, treatment, allPayments, allRefunds] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.findTreatmentById(parsed.data.treatmentId),
        tx.listPayments(),
        tx.listRefunds(),
      ]);
      if (!patient || !treatment || treatment.patientId !== patient.id) {
        throw new Error('Invalid patient or treatment reference.');
      }

      if (parsed.data.paymentId) {
        const linkedPayment = await tx.findPaymentById(parsed.data.paymentId);
        if (
          !linkedPayment ||
          linkedPayment.treatmentId !== treatment.id ||
          linkedPayment.patientId !== patient.id ||
          linkedPayment.verificationStatus !== 'Verified'
        ) {
          throw new Error('Referenced payment must be a Verified payment belonging to this patient treatment.');
        }
      }

      const amountPaisa = bdtToPaisa(parsed.data.amountBdt);
      const verifiedPaidPaisa = allPayments
        .filter((p) => p.treatmentId === treatment.id && p.verificationStatus === 'Verified')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const committedRefundsPaisa = allRefunds
        .filter(
          (r) =>
            r.treatmentId === treatment.id &&
            (r.verificationStatus === 'Verified' || r.verificationStatus === 'Pending Verification'),
        )
        .reduce((acc, r) => acc + r.amountPaisa, 0);

      const maxRefundablePaisa = Math.max(0, verifiedPaidPaisa - committedRefundsPaisa);
      if (amountPaisa > maxRefundablePaisa) {
        throw new Error(
          `Refund amount exceeds refundable verified balance (max refundable: ৳${(maxRefundablePaisa / 100).toLocaleString('en-US')}).`,
        );
      }

      const refSeq = nextSequenceFromCodes(allRefunds.map((r) => r.refundCode));
      const created = {
        id: `ref-${crypto.randomUUID().slice(0, 8)}`,
        refundCode: `REF-${String(refSeq).padStart(4, '0')}`,
        patientId: patient.id,
        patientCode: patient.patientCode,
        patientName: patient.fullName,
        treatmentId: treatment.id,
        paymentId: parsed.data.paymentId ?? null,
        refundDate: parsed.data.refundDate,
        amountPaisa,
        refundMethod: parsed.data.refundMethod,
        reason: parsed.data.reason,
        verificationStatus: 'Pending Verification' as const,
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
          description: `Recorded refund request ${created.refundCode} for ${patient.fullName}.`,
          newValues: { amountPaisa: created.amountPaisa, reason: created.reason },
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
      const next = {
        ...ref,
        verificationStatus: 'Verified' as const,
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
      const next = {
        ...ref,
        verificationStatus: 'Rejected' as const,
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
