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
import { nextSequenceFromCodes } from '../../shared/date.ts';
import { bdtToPaisa } from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import { doctorManageSchema } from '../../shared/validation.ts';

const router = Router();

router.get('/', requireAuth, requirePermission('doctors.view', 'Doctors'), async (req, res) => {
  try {
    const statusFilter = String(req.query.status ?? '').trim();
    const repo = getRepository();
    const data = await repo.withTransaction(async (tx) => {
      const [doctors, cabins] = await Promise.all([tx.listDoctors(), tx.listCabins()]);
      const filtered =
        statusFilter && statusFilter !== 'ALL'
          ? doctors.filter((d) => d.status === statusFilter)
          : doctors;
      return { doctors: filtered, cabins };
    });
    res.json(data);
  } catch (err) {
    console.error('Doctors list error:', err);
    res.status(500).json({ error: 'Unable to load doctors directory.' });
  }
});

router.get('/:id', requireAuth, requirePermission('doctors.view', 'Doctors'), async (req, res) => {
  try {
    const repo = getRepository();
    const doctor = await repo.withTransaction(async (tx) => tx.findDoctorById(String(req.params.id)));
    if (!doctor) {
      res.status(404).json({ error: 'Doctor record not found.' });
      return;
    }
    res.json({ doctor });
  } catch (err) {
    console.error('Doctor detail error:', err);
    res.status(500).json({ error: 'Unable to load doctor record.' });
  }
});

router.post(
  '/',
  requireAuth,
  requireSuperAdmin('Doctors'),
  requirePermission('doctors.manage', 'Doctors'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = doctorManageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid doctor data.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const doctor = await repo.withTransaction(async (tx) => {
        if (parsed.data.defaultCabinId) {
          const cabin = await tx.findCabinById(parsed.data.defaultCabinId);
          if (!cabin) throw new Error('Selected default cabin not found.');
        }
        if (parsed.data.staffProfileId) {
          const staff = await tx.findStaffById(parsed.data.staffProfileId);
          if (!staff) throw new Error('Linked staff profile not found.');
        }

        const existing = await tx.listDoctors();
        const seq = nextSequenceFromCodes(existing.map((d) => d.doctorCode));
        const now = new Date().toISOString();
        const created = {
          id: `doc-${crypto.randomUUID().slice(0, 8)}`,
          doctorCode: `DOC-${String(seq).padStart(3, '0')}`,
          staffProfileId: parsed.data.staffProfileId ?? null,
          legacyStaffId: parsed.data.staffProfileId ?? null,
          name: parsed.data.name,
          phone: parsed.data.phone,
          specialization: parsed.data.specialization,
          qualification: parsed.data.qualification,
          bmdcNumber: parsed.data.bmdcNumber,
          workingDays: parsed.data.workingDays,
          workingHours: parsed.data.workingHours,
          consultationFeePaisa: bdtToPaisa(parsed.data.consultationFeeBdt),
          renewalFeePaisa: bdtToPaisa(parsed.data.renewalFeeBdt),
          availability: parsed.data.availability,
          defaultCabinId: parsed.data.defaultCabinId ?? null,
          status: parsed.data.status,
          notes: parsed.data.notes,
          createdAt: now,
          updatedAt: now,
        };

        await tx.insertDoctor(created);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'DOCTOR_CREATE',
            module: 'Doctors',
            recordType: 'Doctor',
            recordId: created.id,
            description: `Created doctor ${created.name} (${created.doctorCode}) with consultation fee ৳${parsed.data.consultationFeeBdt} / renewal ৳${parsed.data.renewalFeeBdt}.`,
            newValues: {
              doctorCode: created.doctorCode,
              name: created.name,
              consultationFeePaisa: created.consultationFeePaisa,
              renewalFeePaisa: created.renewalFeePaisa,
              status: created.status,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return created;
      });
      res.status(201).json({ doctor });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create doctor.' });
    }
  },
);

router.patch(
  '/:id',
  requireAuth,
  requireSuperAdmin('Doctors'),
  requirePermission('doctors.manage', 'Doctors'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = doctorManageSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid doctor update.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;

    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.findDoctorById(String(req.params.id));
        if (!existing) return { status: 404 as const, error: 'Doctor record not found.' };

        const nextConsultFeePaisa =
          parsed.data.consultationFeeBdt !== undefined
            ? bdtToPaisa(parsed.data.consultationFeeBdt)
            : existing.consultationFeePaisa;
        const nextRenewalFeePaisa =
          parsed.data.renewalFeeBdt !== undefined
            ? bdtToPaisa(parsed.data.renewalFeeBdt)
            : existing.renewalFeePaisa;

        const feesChanged =
          nextConsultFeePaisa !== existing.consultationFeePaisa ||
          nextRenewalFeePaisa !== existing.renewalFeePaisa;

        if (feesChanged && !hasPermission(actor, 'doctors.fees.manage')) {
          return {
            status: 403 as const,
            error: 'Access denied: updating consultation or renewal fees requires doctors.fees.manage.',
          };
        }

        if (parsed.data.defaultCabinId) {
          const cabin = await tx.findCabinById(parsed.data.defaultCabinId);
          if (!cabin) return { status: 400 as const, error: 'Selected default cabin not found.' };
        }
        if (parsed.data.staffProfileId) {
          const staff = await tx.findStaffById(parsed.data.staffProfileId);
          if (!staff) return { status: 400 as const, error: 'Linked staff profile not found.' };
        }

        const next = {
          ...existing,
          name: parsed.data.name ?? existing.name,
          phone: parsed.data.phone ?? existing.phone,
          specialization: parsed.data.specialization ?? existing.specialization,
          qualification: parsed.data.qualification ?? existing.qualification ?? '',
          bmdcNumber: parsed.data.bmdcNumber ?? existing.bmdcNumber ?? '',
          workingDays: parsed.data.workingDays ?? existing.workingDays ?? '',
          workingHours: parsed.data.workingHours ?? existing.workingHours ?? '',
          consultationFeePaisa: nextConsultFeePaisa,
          renewalFeePaisa: nextRenewalFeePaisa,
          availability: parsed.data.availability ?? existing.availability,
          defaultCabinId:
            parsed.data.defaultCabinId !== undefined
              ? (parsed.data.defaultCabinId ?? null)
              : existing.defaultCabinId,
          staffProfileId:
            parsed.data.staffProfileId !== undefined
              ? (parsed.data.staffProfileId ?? null)
              : existing.staffProfileId,
          status: parsed.data.status ?? existing.status,
          notes: parsed.data.notes ?? existing.notes,
          updatedAt: new Date().toISOString(),
        };

        await tx.updateDoctor(next);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: feesChanged ? 'DOCTOR_FEE_UPDATE' : 'DOCTOR_UPDATE',
            module: 'Doctors',
            recordType: 'Doctor',
            recordId: existing.id,
            description: `Updated doctor ${next.name} (${next.doctorCode})${feesChanged ? ' including fee schedule' : ''}.`,
            previousValues: {
              name: existing.name,
              status: existing.status,
              consultationFeePaisa: existing.consultationFeePaisa,
              renewalFeePaisa: existing.renewalFeePaisa,
              defaultCabinId: existing.defaultCabinId,
            },
            newValues: {
              name: next.name,
              status: next.status,
              consultationFeePaisa: next.consultationFeePaisa,
              renewalFeePaisa: next.renewalFeePaisa,
              defaultCabinId: next.defaultCabinId,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );

        return { status: 200 as const, doctor: next };
      });

      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ doctor: result.doctor });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update doctor.' });
    }
  },
);

router.delete(
  '/:id',
  requireAuth,
  requireSuperAdmin('Doctors'),
  requirePermission('doctors.manage', 'Doctors'),
  async (req: AuthenticatedRequest, res) => {
    const repo = getRepository();
    const actor = req.authUser!;

    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.findDoctorById(String(req.params.id));
        if (!existing) return { status: 404 as const, error: 'Doctor record not found.' };

        const [patients, enrollments, treatments, sessions, detoxSessions, dietCards, appointments] =
          await Promise.all([
            tx.listPatients(),
            tx.listServiceEnrollments(),
            tx.listTreatments(),
            tx.listSessions(),
            tx.listDetoxSessions(),
            tx.listDietCards(),
            tx.listAppointments(),
          ]);

        const inUse =
          patients.some(
            (p) =>
              p.assignedDoctorRecordId === existing.id ||
              (existing.legacyStaffId && p.assignedDoctorId === existing.legacyStaffId),
          ) ||
          enrollments.some((se) => se.assignedDoctorId === existing.id) ||
          treatments.some((t) => t.doctorId === existing.id) ||
          sessions.some((s) => s.doctorRecordId === existing.id) ||
          detoxSessions.some((ds) => ds.doctorId === existing.id) ||
          dietCards.some((dc) => dc.assignedDoctorId === existing.id) ||
          appointments.some((a) => a.doctorRecordId === existing.id);

        if (inUse) {
          const deactivated = {
            ...existing,
            status: 'Inactive' as const,
            updatedAt: new Date().toISOString(),
          };
          await tx.updateDoctor(deactivated);
          await tx.insertAuditLog(
            buildAuditLog({
              user: actor,
              action: 'DOCTOR_DEACTIVATE',
              module: 'Doctors',
              recordType: 'Doctor',
              recordId: existing.id,
              description: `Safely deactivated referenced doctor ${existing.name} (${existing.doctorCode}) instead of deleting historical clinical links.`,
              previousValues: { status: existing.status },
              newValues: { status: 'Inactive' },
              success: true,
              ipAddress: getClientIp(req),
            }),
          );
          return { status: 200 as const, doctor: deactivated, deactivated: true };
        }

        await tx.deleteDoctor(existing.id);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'DOCTOR_DELETE',
            module: 'Doctors',
            recordType: 'Doctor',
            recordId: existing.id,
            description: `Deleted unused doctor ${existing.name} (${existing.doctorCode}).`,
            previousValues: { doctorCode: existing.doctorCode, name: existing.name },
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
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to delete doctor.' });
    }
  },
);

export default router;
