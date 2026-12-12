import crypto from 'node:crypto';
import { Router } from 'express';
import { maskAccountNumber } from '../crypto.ts';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import { bankProviderSchema, mfsProviderSchema } from '../../shared/validation.ts';

const router = Router();

router.get('/', requireAuth, requirePermission('providers.view', 'Providers'), async (_req, res) => {
  try {
    const repo = getRepository();
    const data = await repo.withTransaction(async (tx) => {
      const [banks, mfs, payments] = await Promise.all([
        tx.listBankProviders(),
        tx.listMfsProviders(),
        tx.listPayments(),
      ]);
      const referencedBankIds = Array.from(
        new Set(payments.filter((p) => p.providerType === 'Bank' && p.providerId).map((p) => p.providerId!)),
      );
      const referencedMfsIds = Array.from(
        new Set(payments.filter((p) => p.providerType === 'MFS' && p.providerId).map((p) => p.providerId!)),
      );
      return { banks, mfs, referencedBankIds, referencedMfsIds };
    });
    res.json(data);
  } catch (err) {
    console.error('Providers fetch error:', err);
    res.status(500).json({ error: 'Unable to load payment providers.' });
  }
});

router.post('/banks', requireAuth, requirePermission('providers.manage', 'Providers'), async (req: AuthenticatedRequest, res) => {
  const parsed = bankProviderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid bank provider data' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const bank = await repo.withTransaction(async (tx) => {
      const existing = await tx.listBankProviders();
      const seq = nextSequenceFromCodes(existing.map((b) => b.bankCode));
      const { masked, last4 } = maskAccountNumber(parsed.data.accountNumber);
      const created = {
        id: `bnk-${crypto.randomUUID().slice(0, 8)}`,
        bankCode: `BNK-${String(seq).padStart(3, '0')}`,
        bankName: parsed.data.bankName,
        accountName: parsed.data.accountName,
        maskedAccountNumber: masked,
        accountLast4: last4,
        branch: parsed.data.branch,
        routingNumber: parsed.data.routingNumber,
        accountType: parsed.data.accountType,
        status: parsed.data.status,
        notes: parsed.data.notes,
        createdBy: actor.name,
        createdAt: new Date().toISOString(),
      };
      await tx.insertBankProvider(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'BANK_PROVIDER_CREATE',
          module: 'Providers',
          recordType: 'BankProvider',
          recordId: created.id,
          description: `Added bank provider ${created.bankName} (${created.maskedAccountNumber}).`,
          newValues: { bankName: created.bankName, maskedAccountNumber: created.maskedAccountNumber, status: created.status },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return created;
    });
    res.status(201).json({ bank });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add bank provider.' });
  }
});

router.patch('/banks/:id', requireAuth, requirePermission('providers.manage', 'Providers'), async (req: AuthenticatedRequest, res) => {
  const parsed = bankProviderSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid bank update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findBankProviderById(String(req.params.id));
      if (!existing) throw new Error('Bank provider not found.');
      const maskedInfo = parsed.data.accountNumber
        ? maskAccountNumber(parsed.data.accountNumber)
        : { masked: existing.maskedAccountNumber, last4: existing.accountLast4 };
      const next = {
        ...existing,
        bankName: parsed.data.bankName ?? existing.bankName,
        accountName: parsed.data.accountName ?? existing.accountName,
        maskedAccountNumber: maskedInfo.masked,
        accountLast4: maskedInfo.last4,
        branch: parsed.data.branch ?? existing.branch,
        routingNumber: parsed.data.routingNumber ?? existing.routingNumber,
        accountType: parsed.data.accountType ?? existing.accountType,
        status: parsed.data.status ?? existing.status,
        notes: parsed.data.notes ?? existing.notes,
      };
      await tx.updateBankProvider(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'BANK_PROVIDER_UPDATE',
          module: 'Providers',
          recordType: 'BankProvider',
          recordId: existing.id,
          description: `Updated bank provider ${next.bankName} (status: ${next.status}).`,
          previousValues: { status: existing.status, bankName: existing.bankName },
          newValues: { status: next.status, bankName: next.bankName },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ bank: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update bank provider.' });
  }
});

router.post('/mfs', requireAuth, requirePermission('providers.manage', 'Providers'), async (req: AuthenticatedRequest, res) => {
  const parsed = mfsProviderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid MFS provider data' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const provider = await repo.withTransaction(async (tx) => {
      const existing = await tx.listMfsProviders();
      const seq = nextSequenceFromCodes(existing.map((m) => m.providerCode));
      const { masked, last4 } = maskAccountNumber(parsed.data.accountNumber);
      const created = {
        id: `mfs-${crypto.randomUUID().slice(0, 8)}`,
        providerCode: `MFS-${String(seq).padStart(3, '0')}`,
        providerName: parsed.data.providerName,
        accountName: parsed.data.accountName,
        maskedAccountNumber: masked,
        accountLast4: last4,
        accountType: parsed.data.accountType,
        status: parsed.data.status,
        notes: parsed.data.notes,
        createdBy: actor.name,
        createdAt: new Date().toISOString(),
      };
      await tx.insertMfsProvider(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'MFS_PROVIDER_CREATE',
          module: 'Providers',
          recordType: 'MfsProvider',
          recordId: created.id,
          description: `Added MFS provider ${created.providerName} (${created.maskedAccountNumber}).`,
          newValues: { providerName: created.providerName, maskedAccountNumber: created.maskedAccountNumber, status: created.status },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return created;
    });
    res.status(201).json({ provider });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add MFS provider.' });
  }
});

router.patch('/mfs/:id', requireAuth, requirePermission('providers.manage', 'Providers'), async (req: AuthenticatedRequest, res) => {
  const parsed = mfsProviderSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid MFS update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findMfsProviderById(String(req.params.id));
      if (!existing) throw new Error('MFS provider not found.');
      const maskedInfo = parsed.data.accountNumber
        ? maskAccountNumber(parsed.data.accountNumber)
        : { masked: existing.maskedAccountNumber, last4: existing.accountLast4 };
      const next = {
        ...existing,
        providerName: parsed.data.providerName ?? existing.providerName,
        accountName: parsed.data.accountName ?? existing.accountName,
        maskedAccountNumber: maskedInfo.masked,
        accountLast4: maskedInfo.last4,
        accountType: parsed.data.accountType ?? existing.accountType,
        status: parsed.data.status ?? existing.status,
        notes: parsed.data.notes ?? existing.notes,
      };
      await tx.updateMfsProvider(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'MFS_PROVIDER_UPDATE',
          module: 'Providers',
          recordType: 'MfsProvider',
          recordId: existing.id,
          description: `Updated MFS provider ${next.providerName} (status: ${next.status}).`,
          previousValues: { status: existing.status, providerName: existing.providerName },
          newValues: { status: next.status, providerName: next.providerName },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ provider: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update MFS provider.' });
  }
});

router.delete('/banks/:id', requireAuth, requirePermission('providers.manage', 'Providers'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findBankProviderById(String(req.params.id));
      if (!existing) return { status: 404 as const, error: 'Bank provider not found.' };
      const payments = await tx.listPayments();
      const inUse = payments.some((p) => p.providerType === 'Bank' && p.providerId === existing.id);
      if (inUse) {
        return {
          status: 409 as const,
          error: 'Cannot delete bank provider because historical payments reference it. Set its status to Inactive instead.',
        };
      }
      await tx.deleteBankProvider(existing.id);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'BANK_PROVIDER_DELETE',
          module: 'Providers',
          recordType: 'BankProvider',
          recordId: existing.id,
          description: `Deleted unused bank provider ${existing.bankName} (${existing.maskedAccountNumber}).`,
          previousValues: { bankName: existing.bankName, maskedAccountNumber: existing.maskedAccountNumber },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return { status: 200 as const };
    });
    if (result.status !== 200) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete bank provider.' });
  }
});

router.delete('/mfs/:id', requireAuth, requirePermission('providers.manage', 'Providers'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findMfsProviderById(String(req.params.id));
      if (!existing) return { status: 404 as const, error: 'MFS provider not found.' };
      const payments = await tx.listPayments();
      const inUse = payments.some((p) => p.providerType === 'MFS' && p.providerId === existing.id);
      if (inUse) {
        return {
          status: 409 as const,
          error: 'Cannot delete MFS provider because historical payments reference it. Set its status to Inactive instead.',
        };
      }
      await tx.deleteMfsProvider(existing.id);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'MFS_PROVIDER_DELETE',
          module: 'Providers',
          recordType: 'MfsProvider',
          recordId: existing.id,
          description: `Deleted unused MFS provider ${existing.providerName} (${existing.maskedAccountNumber}).`,
          previousValues: { providerName: existing.providerName, maskedAccountNumber: existing.maskedAccountNumber },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return { status: 200 as const };
    });
    if (result.status !== 200) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete MFS provider.' });
  }
});

export default router;
