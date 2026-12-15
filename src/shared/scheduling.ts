import type { Appointment, ClinicSettings } from './types.ts';

export function parseTimeToMinutes(hhmm: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) {
    throw new Error(`Invalid time format "${hhmm}". Expected HH:MM.`);
  }
  const hours = parseInt(match[1], 10);
  const mins = parseInt(match[2], 10);
  if (hours < 0 || hours > 23 || mins < 0 || mins > 59) {
    throw new Error(`Out-of-range time "${hhmm}".`);
  }
  return hours * 60 + mins;
}

export function minutesToTime(totalMinutes: number): string {
  const bounded = Math.max(0, Math.min(23 * 60 + 59, Math.trunc(totalMinutes)));
  const h = Math.floor(bounded / 60);
  const m = bounded % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function computeEndTime(startTime: string, durationMinutes: number): string {
  const startMins = parseTimeToMinutes(startTime);
  const endMins = startMins + durationMinutes;
  if (endMins > 23 * 60 + 59) {
    throw new Error('Appointment end time exceeds clinic operating day.');
  }
  return minutesToTime(endMins);
}

export function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

const INACTIVE_APPOINTMENT_STATUSES = new Set(['Cancelled', 'No Show']);

export function validateAppointmentSlot(params: {
  candidate: {
    id?: string;
    patientId: string;
    machineId?: string | null;
    cabinId?: string | null;
    staffId?: string | null;
    doctorId?: string | null;
    doctorRecordId?: string | null;
    appointmentDate: string;
    startTime: string;
    durationMinutes: number;
  };
  existingAppointments: Appointment[];
  settings: Pick<ClinicSettings, 'operatingHoursStart' | 'operatingHoursEnd'>;
}): { endTime: string } {
  const { candidate, existingAppointments, settings } = params;

  const startMins = parseTimeToMinutes(candidate.startTime);
  const endMins = startMins + candidate.durationMinutes;
  const openMins = parseTimeToMinutes(settings.operatingHoursStart);
  const closeMins = parseTimeToMinutes(settings.operatingHoursEnd);

  if (startMins < openMins || endMins > closeMins) {
    throw new Error(
      `Appointment time ${candidate.startTime}–${minutesToTime(endMins)} is outside clinic operating hours (${settings.operatingHoursStart}–${settings.operatingHoursEnd}).`,
    );
  }

  const endTime = minutesToTime(endMins);

  for (const existing of existingAppointments) {
    if (candidate.id && existing.id === candidate.id) continue;
    if (existing.appointmentDate !== candidate.appointmentDate) continue;
    if (INACTIVE_APPOINTMENT_STATUSES.has(existing.status)) continue;

    const exStart = parseTimeToMinutes(existing.startTime);
    const exEnd = parseTimeToMinutes(existing.endTime);

    if (!intervalsOverlap(startMins, endMins, exStart, exEnd)) continue;

    if (candidate.machineId && existing.machineId && existing.machineId === candidate.machineId) {
      throw new Error(
        `Machine conflict: ${existing.machineName} is already booked from ${existing.startTime} to ${existing.endTime} (${existing.appointmentCode}).`,
      );
    }
    if (candidate.cabinId && existing.cabinId && existing.cabinId === candidate.cabinId) {
      throw new Error(
        `Cabin conflict: ${existing.cabinNumber ?? 'Selected cabin'} is already booked from ${existing.startTime} to ${existing.endTime} (${existing.appointmentCode}).`,
      );
    }
    if (existing.patientId === candidate.patientId) {
      throw new Error(
        `Patient conflict: ${existing.patientName} already has an appointment from ${existing.startTime} to ${existing.endTime} (${existing.appointmentCode}).`,
      );
    }
    if (candidate.staffId && existing.staffId && existing.staffId === candidate.staffId) {
      throw new Error(
        `Staff conflict: ${existing.staffName ?? 'Assigned operator'} is already assigned from ${existing.startTime} to ${existing.endTime} (${existing.appointmentCode}).`,
      );
    }
    const doctorConflict =
      (candidate.doctorRecordId &&
        existing.doctorRecordId &&
        existing.doctorRecordId === candidate.doctorRecordId) ||
      (candidate.doctorId && existing.doctorId && existing.doctorId === candidate.doctorId);
    if (doctorConflict) {
      throw new Error(
        `Doctor conflict: ${existing.doctorName ?? 'Assigned doctor'} is already scheduled from ${existing.startTime} to ${existing.endTime} (${existing.appointmentCode}).`,
      );
    }
  }

  return { endTime };
}
