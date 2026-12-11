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
import { validateAppointmentSlot } from '../../shared/scheduling.ts';
import { appointmentCreateSchema } from '../../shared/validation.ts';

const router = Router();

const appointmentUpdateSchema = z.object({
  status: z.enum(['Scheduled', 'Confirmed', 'In Progress', 'Completed', 'Cancelled', 'No Show']).optional(),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  durationMinutes: z.coerce.number().int().min(15).max(180).optional(),
  machineId: z.string().optional(),
  staffId: z.string().nullable().optional(),
  doctorId: z.string().nullable().optional(),
  notes: z.string().max(600).optional(),
});

router.get('/', requireAuth, requirePermission('appointments.view', 'Appointments'), async (req, res) => {
  try {
    const dateFilter = String(req.query.date ?? '').trim();
    const repo = getRepository();

    const data = await repo.withTransaction(async (tx) => {
      const [appointments, machines, patients, treatments, staff, settings] = await Promise.all([
        tx.listAppointments(),
        tx.listMachines(),
        tx.listPatients(),
        tx.listTreatments(),
        tx.listStaff(),
        tx.getSettings(),
      ]);

      const filtered = dateFilter
        ? appointments.filter((a) => a.appointmentDate === dateFilter)
        : appointments;

      return {
        appointments: filtered,
        machines,
        patients: patients.filter((p) => p.status !== 'Archived'),
        treatments,
        staff,
        operatingHours: {
          start: settings.operatingHoursStart,
          end: settings.operatingHoursEnd,
          defaultDuration: settings.appointmentDurationMinutes,
        },
      };
    });

    res.json(data);
  } catch (err) {
    console.error('Appointments list error:', err);
    res.status(500).json({ error: 'Unable to load appointments.' });
  }
});

router.post('/', requireAuth, requirePermission('appointments.manage', 'Appointments'), async (req: AuthenticatedRequest, res) => {
  const parsed = appointmentCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid appointment input' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const appointment = await repo.withTransaction(async (tx) => {
      await tx.acquireAppointmentDateLock(parsed.data.appointmentDate);
      const [patient, machine, settings, existingAppointments] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.findMachineById(parsed.data.machineId),
        tx.getSettings(),
        tx.listAppointments(),
      ]);

      if (!patient) throw new Error('Patient not found.');
      if (!machine) throw new Error('Machine/Bed not found.');
      if (machine.status === 'Maintenance') {
        throw new Error(`${machine.name} is currently in Maintenance and cannot be booked.`);
      }

      const staffMember = parsed.data.staffId ? await tx.findStaffById(parsed.data.staffId) : null;
      const doctor = parsed.data.doctorId ? await tx.findStaffById(parsed.data.doctorId) : null;

      const { endTime } = validateAppointmentSlot({
        candidate: {
          patientId: patient.id,
          machineId: machine.id,
          staffId: staffMember?.id ?? null,
          doctorId: doctor?.id ?? null,
          appointmentDate: parsed.data.appointmentDate,
          startTime: parsed.data.startTime,
          durationMinutes: parsed.data.durationMinutes,
        },
        existingAppointments,
        settings,
      });

      const now = new Date().toISOString();
      const aptSeq = nextSequenceFromCodes(existingAppointments.map((a) => a.appointmentCode));
      const created = {
        id: `apt-${crypto.randomUUID().slice(0, 8)}`,
        appointmentCode: `APT-${String(aptSeq).padStart(4, '0')}`,
        patientId: patient.id,
        patientName: patient.fullName,
        patientCode: patient.patientCode,
        treatmentId: parsed.data.treatmentId ?? null,
        machineId: machine.id,
        machineName: machine.name,
        staffId: staffMember?.id ?? null,
        staffName: staffMember?.name ?? null,
        doctorId: doctor?.id ?? null,
        doctorName: doctor?.name ?? null,
        appointmentDate: parsed.data.appointmentDate,
        startTime: parsed.data.startTime,
        endTime,
        durationMinutes: parsed.data.durationMinutes,
        appointmentType: parsed.data.appointmentType,
        status: 'Scheduled' as const,
        notes: parsed.data.notes,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertAppointment(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'APPOINTMENT_CREATE',
          module: 'Appointments',
          recordType: 'Appointment',
          recordId: created.id,
          description: `Scheduled ${created.appointmentCode} for ${patient.fullName} on ${machine.name} (${created.appointmentDate} ${created.startTime}-${created.endTime}).`,
          newValues: {
            appointmentCode: created.appointmentCode,
            date: created.appointmentDate,
            time: `${created.startTime}-${created.endTime}`,
            machine: machine.name,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return created;
    });
    res.status(201).json({ appointment });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Scheduling conflict detected.' });
  }
});

router.patch('/:id', requireAuth, requirePermission('appointments.manage', 'Appointments'), async (req: AuthenticatedRequest, res) => {
  const parsed = appointmentUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid appointment update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findAppointmentById(String(req.params.id));
      if (!existing) throw new Error('Appointment not found.');

      const nextDate = parsed.data.appointmentDate ?? existing.appointmentDate;
      const datesToLock = Array.from(new Set([existing.appointmentDate, nextDate])).sort();
      for (const d of datesToLock) {
        await tx.acquireAppointmentDateLock(d);
      }

      const settings = await tx.getSettings();
      const all = await tx.listAppointments();

      const nextMachine = parsed.data.machineId
        ? await tx.findMachineById(parsed.data.machineId)
        : await tx.findMachineById(existing.machineId);
      if (!nextMachine) throw new Error('Machine/Bed not found.');

      const nextStaff =
        parsed.data.staffId !== undefined
          ? parsed.data.staffId
            ? await tx.findStaffById(parsed.data.staffId)
            : null
          : undefined;
      const nextDoctor =
        parsed.data.doctorId !== undefined
          ? parsed.data.doctorId
            ? await tx.findStaffById(parsed.data.doctorId)
            : null
          : undefined;

      const nextStart = parsed.data.startTime ?? existing.startTime;
      const nextDuration = parsed.data.durationMinutes ?? existing.durationMinutes;
      const nextStatus = parsed.data.status ?? existing.status;

      if (!['Cancelled', 'No Show'].includes(nextStatus) && nextMachine.status === 'Maintenance') {
        throw new Error(`${nextMachine.name} is currently in Maintenance and cannot be booked.`);
      }

      let nextEnd = existing.endTime;
      if (!['Cancelled', 'No Show'].includes(nextStatus)) {
        const resSlot = validateAppointmentSlot({
          candidate: {
            id: existing.id,
            patientId: existing.patientId,
            machineId: nextMachine.id,
            staffId: nextStaff !== undefined ? (nextStaff?.id ?? null) : existing.staffId,
            doctorId: nextDoctor !== undefined ? (nextDoctor?.id ?? null) : existing.doctorId,
            appointmentDate: nextDate,
            startTime: nextStart,
            durationMinutes: nextDuration,
          },
          existingAppointments: all,
          settings,
        });
        nextEnd = resSlot.endTime;
      }

      const next = {
        ...existing,
        machineId: nextMachine.id,
        machineName: nextMachine.name,
        staffId: nextStaff !== undefined ? (nextStaff?.id ?? null) : existing.staffId,
        staffName: nextStaff !== undefined ? (nextStaff?.name ?? null) : existing.staffName,
        doctorId: nextDoctor !== undefined ? (nextDoctor?.id ?? null) : existing.doctorId,
        doctorName: nextDoctor !== undefined ? (nextDoctor?.name ?? null) : existing.doctorName,
        appointmentDate: nextDate,
        startTime: nextStart,
        endTime: nextEnd,
        durationMinutes: nextDuration,
        status: nextStatus,
        notes: parsed.data.notes ?? existing.notes,
        updatedAt: new Date().toISOString(),
      };

      await tx.updateAppointment(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'APPOINTMENT_UPDATE',
          module: 'Appointments',
          recordType: 'Appointment',
          recordId: existing.id,
          description: `Updated appointment ${existing.appointmentCode} (${existing.status} -> ${next.status}).`,
          previousValues: { status: existing.status, date: existing.appointmentDate, startTime: existing.startTime },
          newValues: { status: next.status, date: next.appointmentDate, startTime: next.startTime },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ appointment: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update appointment.' });
  }
});

export default router;
