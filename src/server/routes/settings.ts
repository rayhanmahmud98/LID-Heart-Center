import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { computeSha256 } from '../crypto.ts';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { getDhakaYear, nextSequenceFromCodes } from '../../shared/date.ts';
import { bdtToPaisa } from '../../shared/money.ts';
import { hasPermission, isSuperAdmin } from '../../shared/rbac.ts';

const router = Router();

const settingsUpdateSchema = z.object({
  clinicName: z.string().trim().min(2).max(160),
  address: z.string().trim().min(5).max(300),
  phone: z.string().trim().min(6).max(40),
  email: z.string().trim().email(),
  operatingHoursStart: z.string().regex(/^\d{2}:\d{2}$/),
  operatingHoursEnd: z.string().regex(/^\d{2}:\d{2}$/),
  appointmentDurationMinutes: z.coerce.number().int().min(15).max(180),
  patientIdPrefix: z.string().trim().min(2).max(15),
  receiptPrefix: z.string().trim().min(2).max(15),
  defaultPackageFeeBdt: z.coerce.number().min(0),
  maxSessionsPerPackage: z.union([z.literal(35), z.literal(36)]).optional(),
  defaultSessionDurations: z
    .object({
      session1: z.coerce.number().int().min(10).max(120),
      session2: z.coerce.number().int().min(10).max(120),
      session3Plus: z.coerce.number().int().min(10).max(120),
    })
    .optional(),
  paymentDeadlineDays: z.coerce.number().int().min(1).max(365).optional(),
  freeConsultationDays: z.coerce.number().int().min(1).max(365).optional(),
  sessionTimeoutMinutes: z.coerce.number().int().min(15).max(1440),
  enforceDuplicateTrxIdCheck: z.boolean(),
  requireFollowUpReminderAlerts: z.boolean(),
  backupRetentionDays: z.coerce.number().int().min(7).max(3650),
  logoUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .refine(
      (v) => !v || v.startsWith('/') || /^https?:\/\//i.test(v),
      'Logo URL must be an https://, http://, or relative /assets/... path.',
    ),
  voucherPrefix: z.string().trim().min(2).max(15).optional(),
  receiptHeaderSubtitle: z.string().trim().max(160).optional(),
  receiptFooterText: z.string().trim().max(320).optional(),
  voucherFooterText: z.string().trim().max(320).optional(),
  defaultPrintMode: z.enum(['a4-dual', 'a5-single']).optional(),
  receiptSignatureLabel: z.string().trim().min(2).max(80).optional(),
  voucherPreparedLabel: z.string().trim().min(2).max(60).optional(),
  voucherReceivedLabel: z.string().trim().min(2).max(60).optional(),
  voucherApprovedLabel: z.string().trim().min(2).max(60).optional(),
});

const confirmSchema = z.object({
  confirmPhrase: z.string().min(1),
});

router.get('/', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const repo = getRepository();
    const actor = req.authUser!;
    const canViewSettings =
      hasPermission(actor, 'settings.manage') ||
      hasPermission(actor, 'backup.manage');
    if (!canViewSettings) {
      await repo.appendAuditLog(
        buildAuditLog({
          user: actor,
          action: 'ACCESS_DENIED',
          module: 'Settings',
          recordType: 'ClinicSettings',
          recordId: 'clinic_settings',
          description: `Access denied for ${actor.name} (${actor.role}) requesting Settings endpoint.`,
          success: false,
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({ error: 'Insufficient permission to access clinic settings.' });
      return;
    }
    const canManageBackups = hasPermission(actor, 'backup.manage');
    const storageStatus = await repo.getStorageStatus();
    const data = await repo.withTransaction(async (tx) => {
      const [settings, backups] = await Promise.all([
        tx.getSettings(),
        canManageBackups ? tx.listBackups() : Promise.resolve([]),
      ]);
      return { settings, backups, storageStatus };
    });
    res.json(data);
  } catch (err) {
    console.error('Settings get error:', err);
    res.status(500).json({ error: 'Unable to load clinic settings.' });
  }
});

router.put('/', requireAuth, requirePermission('settings.manage', 'Settings'), async (req: AuthenticatedRequest, res) => {
  const parsed = settingsUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const result = await repo.withTransaction(async (tx) => {
      const current = await tx.getSettings();
      const nextDefaultFeePaisa = bdtToPaisa(parsed.data.defaultPackageFeeBdt);
      const nextMaxSessions = parsed.data.maxSessionsPerPackage ?? current.maxSessionsPerPackage;
      const nextDurations = parsed.data.defaultSessionDurations ?? current.defaultSessionDurations;
      const nextDeadlineDays = parsed.data.paymentDeadlineDays ?? current.paymentDeadlineDays;
      const nextFreeConsultDays = parsed.data.freeConsultationDays ?? current.freeConsultationDays;

      const pricingOrRulesChanged =
        nextDefaultFeePaisa !== current.defaultPackageFeePaisa ||
        nextMaxSessions !== current.maxSessionsPerPackage ||
        nextDeadlineDays !== current.paymentDeadlineDays ||
        nextFreeConsultDays !== current.freeConsultationDays ||
        JSON.stringify(nextDurations) !== JSON.stringify(current.defaultSessionDurations);

      if (pricingOrRulesChanged && !isSuperAdmin(actor)) {
        return { forbidden: true as const };
      }

      const next = {
        ...current,
        clinicName: parsed.data.clinicName,
        address: parsed.data.address,
        phone: parsed.data.phone,
        email: parsed.data.email,
        operatingHoursStart: parsed.data.operatingHoursStart,
        operatingHoursEnd: parsed.data.operatingHoursEnd,
        appointmentDurationMinutes: parsed.data.appointmentDurationMinutes,
        patientIdPrefix: parsed.data.patientIdPrefix,
        receiptPrefix: parsed.data.receiptPrefix,
        defaultPackageFeePaisa: nextDefaultFeePaisa,
        maxSessionsPerPackage: nextMaxSessions,
        defaultSessionDurations: nextDurations,
        paymentDeadlineDays: nextDeadlineDays,
        freeConsultationDays: nextFreeConsultDays,
        sessionTimeoutMinutes: parsed.data.sessionTimeoutMinutes,
        enforceDuplicateTrxIdCheck: parsed.data.enforceDuplicateTrxIdCheck,
        requireFollowUpReminderAlerts: parsed.data.requireFollowUpReminderAlerts,
        backupRetentionDays: parsed.data.backupRetentionDays,
        logoUrl: parsed.data.logoUrl ?? current.logoUrl ?? '',
        voucherPrefix: parsed.data.voucherPrefix ?? current.voucherPrefix ?? 'VCH',
        receiptHeaderSubtitle:
          parsed.data.receiptHeaderSubtitle ??
          current.receiptHeaderSubtitle ??
          'Non-Invasive Cardiology & EECP Center',
        receiptFooterText:
          parsed.data.receiptFooterText ??
          current.receiptFooterText ??
          'Thank you for your payment. Please keep this official cash receipt for your records.',
        voucherFooterText:
          parsed.data.voucherFooterText ??
          current.voucherFooterText ??
          'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
        defaultPrintMode: parsed.data.defaultPrintMode ?? current.defaultPrintMode ?? 'a4-dual',
        receiptSignatureLabel:
          parsed.data.receiptSignatureLabel ??
          current.receiptSignatureLabel ??
          'Authorized Signature & Seal',
        voucherPreparedLabel:
          parsed.data.voucherPreparedLabel ?? current.voucherPreparedLabel ?? 'PREPARED BY',
        voucherReceivedLabel:
          parsed.data.voucherReceivedLabel ?? current.voucherReceivedLabel ?? 'RECEIVED BY',
        voucherApprovedLabel:
          parsed.data.voucherApprovedLabel ?? current.voucherApprovedLabel ?? 'APPROVED BY',
      };
      await tx.updateSettings(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'SETTINGS_UPDATE',
          module: 'Settings',
          recordType: 'ClinicSettings',
          recordId: 'clinic_settings',
          description: `Updated clinic operational settings (${next.operatingHoursStart}–${next.operatingHoursEnd}).`,
          previousValues: {
            operatingHoursStart: current.operatingHoursStart,
            operatingHoursEnd: current.operatingHoursEnd,
            defaultPackageFeePaisa: current.defaultPackageFeePaisa,
          },
          newValues: {
            operatingHoursStart: next.operatingHoursStart,
            operatingHoursEnd: next.operatingHoursEnd,
            defaultPackageFeePaisa: next.defaultPackageFeePaisa,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return { forbidden: false as const, settings: next };
    });

    if (result.forbidden) {
      await repo.appendAuditLog(
        buildAuditLog({
          user: actor,
          action: 'ACCESS_DENIED',
          module: 'Settings',
          recordType: 'ClinicSettings',
          recordId: 'service_pricing_rules',
          description: `Blocked non-Super Admin attempt by ${actor.name} (${actor.role}) to alter service pricing or protocol rules.`,
          success: false,
          reason: 'Super Admin required for pricing and service configuration changes.',
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({
        error: 'Forbidden: Only Super Admin (Clinic Owner) may change service fees or protocol configurations.',
      });
      return;
    }

    res.json({ settings: result.settings });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update settings.' });
  }
});

router.post('/backups', requireAuth, requirePermission('backup.manage', 'Backup'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const snapshot = await repo.exportBackupSnapshot();
    const checksum = computeSha256(snapshot);

    const backup = await repo.withTransaction(async (tx) => {
      const existing = await tx.listBackups();
      const seq = nextSequenceFromCodes(existing.map((b) => b.backupCode));
      const record = {
        id: `bkp-${crypto.randomUUID().slice(0, 8)}`,
        backupCode: `BKP-${getDhakaYear()}-${String(seq).padStart(4, '0')}`,
        createdAt: new Date().toISOString(),
        createdById: actor.id,
        createdByName: actor.name,
        environmentMode: snapshot.settings.environmentMode,
        scope: 'Full Clinic Database Snapshot',
        recordCounts: {
          patients: snapshot.patients.length,
          treatments: snapshot.treatments.length,
          sessions: snapshot.sessions.length,
          payments: snapshot.payments.length,
          expenses: snapshot.expenses.length,
          auditLogs: snapshot.auditLogs.length,
        },
        checksumSha256: checksum,
        status: 'Verified' as const,
        notes: 'Manual verified backup initiated by administrator',
      };
      await tx.insertBackup(record, snapshot);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'BACKUP_CREATE',
          module: 'Backup',
          recordType: 'Backup',
          recordId: record.id,
          description: `Created manual backup ${record.backupCode} (SHA-256: ${checksum.slice(0, 12)}...).`,
          newValues: record.recordCounts,
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return record;
    });
    res.status(201).json({ backup });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Backup creation failed.' });
  }
});

router.post('/backups/:id/restore', requireAuth, requirePermission('backup.manage', 'Backup'), async (req: AuthenticatedRequest, res) => {
  const parsed = confirmSchema.safeParse(req.body);
  if (!parsed.success || parsed.data.confirmPhrase !== 'CONFIRM RESTORE') {
    res.status(400).json({ error: 'Type "CONFIRM RESTORE" to confirm database restore.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const backup = await repo.withTransaction(async (tx) => tx.findBackupById(String(req.params.id)));
    if (!backup) {
      res.status(404).json({ error: 'Backup record not found.' });
      return;
    }
    const current = await repo.exportBackupSnapshot();
    await repo.restoreBackupSnapshot(current, backup.id);
    await repo.appendAuditLog(
      buildAuditLog({
        user: actor,
        action: 'BACKUP_RESTORE',
        module: 'Backup',
        recordType: 'Backup',
        recordId: backup.id,
        description: `Restored clinic snapshot from backup ${backup.backupCode}.`,
        success: true,
        ipAddress: getClientIp(req),
      }),
    );
    res.json({ ok: true, restoredBackup: backup.backupCode });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to restore backup.' });
  }
});

export default router;
