import crypto from 'node:crypto';
import { Router } from 'express';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  requireSuperAdmin,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { cabinManageSchema } from '../../shared/validation.ts';

const router = Router();

router.get('/', requireAuth, requirePermission('cabins.view', 'Cabins'), async (req, res) => {
  try {
    const statusFilter = String(req.query.status ?? '').trim();
    const typeFilter = String(req.query.cabinType ?? '').trim();
    const repo = getRepository();
    const cabins = await repo.withTransaction(async (tx) => tx.listCabins());
    const filtered = cabins.filter((c) => {
      if (statusFilter && statusFilter !== 'ALL' && c.status !== statusFilter) return false;
      if (typeFilter && typeFilter !== 'ALL' && c.cabinType !== typeFilter) return false;
      return true;
    });
    res.json({ cabins: filtered });
  } catch (err) {
    console.error('Cabins list error:', err);
    res.status(500).json({ error: 'Unable to load cabins.' });
  }
});

router.get('/:id', requireAuth, requirePermission('cabins.view', 'Cabins'), async (req, res) => {
  try {
    const repo = getRepository();
    const cabin = await repo.withTransaction(async (tx) => tx.findCabinById(String(req.params.id)));
    if (!cabin) {
      res.status(404).json({ error: 'Cabin not found.' });
      return;
    }
    res.json({ cabin });
  } catch (err) {
    console.error('Cabin detail error:', err);
    res.status(500).json({ error: 'Unable to load cabin.' });
  }
});

router.post(
  '/',
  requireAuth,
  requireSuperAdmin('Cabins'),
  requirePermission('cabins.manage', 'Cabins'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = cabinManageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid cabin data.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.listCabins();
        if (
          existing.some(
            (c) => c.cabinNumber.toLowerCase() === parsed.data.cabinNumber.trim().toLowerCase(),
          )
        ) {
          return {
            status: 409 as const,
            error: `Cabin number "${parsed.data.cabinNumber}" already exists.`,
          };
        }

        const now = new Date().toISOString();
        const created = {
          id: `cab-${crypto.randomUUID().slice(0, 8)}`,
          cabinNumber: parsed.data.cabinNumber,
          cabinName: parsed.data.cabinName,
          cabinType: parsed.data.cabinType,
          status: parsed.data.status,
          notes: parsed.data.notes,
          createdAt: now,
          updatedAt: now,
        };
        await tx.insertCabin(created);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'CABIN_CREATE',
            module: 'Cabins',
            recordType: 'Cabin',
            recordId: created.id,
            description: `Created cabin ${created.cabinNumber} (${created.cabinName}, ${created.cabinType}).`,
            newValues: {
              cabinNumber: created.cabinNumber,
              cabinName: created.cabinName,
              cabinType: created.cabinType,
              status: created.status,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 201 as const, cabin: created };
      });
      if (result.status !== 201) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ cabin: result.cabin });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create cabin.' });
    }
  },
);

router.patch(
  '/:id',
  requireAuth,
  requireSuperAdmin('Cabins'),
  requirePermission('cabins.manage', 'Cabins'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = cabinManageSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid cabin update.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.findCabinById(String(req.params.id));
        if (!existing) return { status: 404 as const, error: 'Cabin not found.' };

        const nextCabinNumber = parsed.data.cabinNumber ?? existing.cabinNumber;
        const allCabins = await tx.listCabins();
        if (
          allCabins.some(
            (c) =>
              c.id !== existing.id &&
              c.cabinNumber.toLowerCase() === nextCabinNumber.trim().toLowerCase(),
          )
        ) {
          return {
            status: 409 as const,
            error: `Cabin number "${nextCabinNumber}" already exists.`,
          };
        }

        const next = {
          ...existing,
          cabinNumber: nextCabinNumber,
          cabinName: parsed.data.cabinName ?? existing.cabinName,
          cabinType: parsed.data.cabinType ?? existing.cabinType,
          status: parsed.data.status ?? existing.status,
          notes: parsed.data.notes ?? existing.notes,
          updatedAt: new Date().toISOString(),
        };
        await tx.updateCabin(next);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'CABIN_UPDATE',
            module: 'Cabins',
            recordType: 'Cabin',
            recordId: existing.id,
            description: `Updated cabin ${next.cabinNumber} (${next.status}).`,
            previousValues: {
              cabinNumber: existing.cabinNumber,
              cabinName: existing.cabinName,
              cabinType: existing.cabinType,
              status: existing.status,
            },
            newValues: {
              cabinNumber: next.cabinNumber,
              cabinName: next.cabinName,
              cabinType: next.cabinType,
              status: next.status,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 200 as const, cabin: next };
      });
      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ cabin: result.cabin });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update cabin.' });
    }
  },
);

router.delete(
  '/:id',
  requireAuth,
  requireSuperAdmin('Cabins'),
  requirePermission('cabins.manage', 'Cabins'),
  async (req: AuthenticatedRequest, res) => {
    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.findCabinById(String(req.params.id));
        if (!existing) return { status: 404 as const, error: 'Cabin not found.' };

        const [machines, doctors, appointments, detoxSessions] = await Promise.all([
          tx.listMachines(),
          tx.listDoctors(),
          tx.listAppointments(),
          tx.listDetoxSessions(),
        ]);

        const inUse =
          machines.some((m) => m.cabinId === existing.id) ||
          doctors.some((d) => d.defaultCabinId === existing.id) ||
          appointments.some((a) => a.cabinId === existing.id) ||
          detoxSessions.some((s) => s.cabinId === existing.id);

        if (inUse) {
          const deactivated = {
            ...existing,
            status: 'Inactive' as const,
            updatedAt: new Date().toISOString(),
          };
          await tx.updateCabin(deactivated);
          await tx.insertAuditLog(
            buildAuditLog({
              user: actor,
              action: 'CABIN_DEACTIVATE',
              module: 'Cabins',
              recordType: 'Cabin',
              recordId: existing.id,
              description: `Safely deactivated referenced cabin ${existing.cabinNumber} instead of deleting historical links.`,
              previousValues: { status: existing.status },
              newValues: { status: 'Inactive' },
              success: true,
              ipAddress: getClientIp(req),
            }),
          );
          return { status: 200 as const, cabin: deactivated, deactivated: true };
        }

        await tx.deleteCabin(existing.id);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'CABIN_DELETE',
            module: 'Cabins',
            recordType: 'Cabin',
            recordId: existing.id,
            description: `Deleted unused cabin ${existing.cabinNumber} (${existing.cabinName}).`,
            previousValues: { cabinNumber: existing.cabinNumber, cabinName: existing.cabinName },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 200 as const, deleted: true };
      });
      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to delete cabin.' });
    }
  },
);

export default router;
