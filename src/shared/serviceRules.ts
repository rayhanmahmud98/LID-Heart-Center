import {
  addCalendarMonthsIso,
  diffCalendarDaysIso,
  isValidIsoDate,
} from './date.ts';
import {
  calculatePaymentDeadlineDate,
  DETOX_MAX_SESSIONS,
  DETOX_MIN_SESSIONS,
  PAYMENT_DEADLINE_DAYS,
} from './eecpRules.ts';
import { calculateRemainingBalancePaisa } from './money.ts';
import { hasPermission, isSuperAdmin } from './rbac.ts';
import type {
  Appointment,
  ConsultationEntitlementResult,
  DetoxSession,
  DietAdherenceStatus,
  DietCard,
  DietDailyLog,
  Doctor,
  Patient,
  PaymentDeadlineStatus,
  SessionStatus,
  TreatmentStatus,
  UserRecord,
} from './types.ts';

// ---------------------------------------------------------------------------
// 1. Detox Medicine Rules (20-25 prescribed sessions, flexible duration)
// ---------------------------------------------------------------------------

export function validateDetoxTargetSessions(targetSessions: number): void {
  if (
    !Number.isInteger(targetSessions) ||
    targetSessions < DETOX_MIN_SESSIONS ||
    targetSessions > DETOX_MAX_SESSIONS
  ) {
    throw new Error(
      `Detox prescribed sessions must be an integer between ${DETOX_MIN_SESSIONS} and ${DETOX_MAX_SESSIONS}.`,
    );
  }
}

export function countDetoxCompletedProgress(
  sessions: Pick<DetoxSession, 'id' | 'sessionNumber' | 'status'>[],
  targetSessions: number,
): number {
  const uniqueCompleted = new Set(
    sessions.filter((s) => s.status === 'Completed').map((s) => s.sessionNumber),
  );
  return Math.min(uniqueCompleted.size, targetSessions);
}

export function validateDetoxSessionTransition(params: {
  existingSessions: Pick<DetoxSession, 'id' | 'sessionNumber' | 'status'>[];
  targetSessionId?: string;
  sessionNumber: number;
  nextStatus: SessionStatus;
  targetSessions: number;
  startTime: string;
  endTime: string;
}): void {
  const {
    existingSessions,
    targetSessionId,
    sessionNumber,
    nextStatus,
    targetSessions,
    startTime,
    endTime,
  } = params;

  validateDetoxTargetSessions(targetSessions);

  if (!Number.isInteger(sessionNumber) || sessionNumber < 1 || sessionNumber > targetSessions) {
    throw new Error(
      `Detox session number must be an integer between 1 and ${targetSessions} (prescribed target).`,
    );
  }

  // Flexible duration: enforce only valid chronological start/end time, never a fixed 1-hour lock.
  if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime) || endTime <= startTime) {
    throw new Error('Detox session end time must be strictly after start time.');
  }

  if (nextStatus === 'Completed') {
    const duplicate = existingSessions.find(
      (s) =>
        s.id !== targetSessionId &&
        s.status === 'Completed' &&
        s.sessionNumber === sessionNumber,
    );
    if (duplicate) {
      throw new Error(
        `Detox session #${sessionNumber} is already recorded as Completed for this enrollment.`,
      );
    }

    const otherCompletedCount = existingSessions.filter(
      (s) => s.id !== targetSessionId && s.status === 'Completed',
    ).length;
    if (otherCompletedCount >= targetSessions) {
      throw new Error(
        `Detox enrollment cannot exceed ${targetSessions} completed sessions.`,
      );
    }
  }
}

export function validateDetoxCompletion(params: {
  nextStatus: TreatmentStatus;
  sessions: Pick<DetoxSession, 'id' | 'sessionNumber' | 'status'>[];
  targetSessions: number;
}): void {
  const { nextStatus, sessions, targetSessions } = params;
  validateDetoxTargetSessions(targetSessions);
  if (nextStatus === 'Completed') {
    const completed = countDetoxCompletedProgress(sessions, targetSessions);
    if (completed < targetSessions) {
      throw new Error(
        `Detox enrollment cannot be marked Completed until ${targetSessions} valid Completed sessions exist (currently ${completed}/${targetSessions}).`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Diet Card & Daily Progress Rules (clinician-entered only)
// ---------------------------------------------------------------------------

export function validateDietCardInput(params: {
  patient: Pick<Patient, 'id' | 'status'> | null | undefined;
  doctor: Pick<Doctor, 'id' | 'status'> | null | undefined;
  title: string;
  startDate: string;
  reviewDate?: string | null;
  endDate?: string | null;
  mealPlan: Record<string, unknown>;
}): void {
  const { patient, doctor, title, startDate, reviewDate, endDate, mealPlan } = params;

  if (!patient) {
    throw new Error('Patient not found for Diet Card.');
  }
  if (patient.status === 'Archived') {
    throw new Error('Cannot create a Diet Card for an Archived patient.');
  }
  if (!doctor || doctor.status !== 'Active') {
    throw new Error('An Active clinician/doctor must be assigned to the Diet Card.');
  }
  if (!title.trim() || title.trim().length < 2) {
    throw new Error('Diet Card title is required.');
  }
  if (!isValidIsoDate(startDate)) {
    throw new Error('Diet Card startDate must be a valid YYYY-MM-DD date.');
  }
  if (reviewDate !== undefined && reviewDate !== null && reviewDate !== '') {
    if (!isValidIsoDate(reviewDate)) {
      throw new Error('Diet Card reviewDate must be a valid YYYY-MM-DD date.');
    }
    if (reviewDate < startDate) {
      throw new Error('Diet Card review date cannot be earlier than start date.');
    }
  }
  if (endDate !== undefined && endDate !== null && endDate !== '') {
    if (!isValidIsoDate(endDate)) {
      throw new Error('Diet Card endDate must be a valid YYYY-MM-DD date.');
    }
    if (endDate < startDate) {
      throw new Error('Diet Card end date cannot be earlier than start date.');
    }
  }
  if (!mealPlan || typeof mealPlan !== 'object' || Object.keys(mealPlan).length === 0) {
    throw new Error('Clinician-supplied mealPlan entries are required (no auto-generated plan).');
  }
}

export function validateDietDailyLogInput(params: {
  dietCard: Pick<DietCard, 'id' | 'startDate' | 'endDate' | 'status'> | null | undefined;
  existingLogs: Pick<DietDailyLog, 'id' | 'dietCardId' | 'logDate'>[];
  targetLogId?: string;
  logDate: string;
  adherenceStatus: DietAdherenceStatus;
  weightKgTenths?: number | null;
}): void {
  const { dietCard, existingLogs, targetLogId, logDate, adherenceStatus, weightKgTenths } = params;

  if (!dietCard) {
    throw new Error('Diet Card not found.');
  }
  if (dietCard.status === 'Discontinued') {
    throw new Error('Cannot log progress on a Discontinued Diet Card.');
  }
  if (!isValidIsoDate(logDate)) {
    throw new Error('Daily log date must be a valid YYYY-MM-DD date.');
  }
  if (logDate < dietCard.startDate) {
    throw new Error(`Daily log date (${logDate}) cannot precede Diet Card start date (${dietCard.startDate}).`);
  }
  if (dietCard.endDate && logDate > dietCard.endDate) {
    throw new Error(`Daily log date (${logDate}) cannot exceed Diet Card end date (${dietCard.endDate}).`);
  }
  if (!['Followed', 'Partial', 'Missed'].includes(adherenceStatus)) {
    throw new Error('Invalid diet adherence status.');
  }
  if (weightKgTenths !== undefined && weightKgTenths !== null) {
    if (!Number.isInteger(weightKgTenths) || weightKgTenths < 100 || weightKgTenths > 3500) {
      throw new Error('Weight must be between 10.0 kg and 350.0 kg.');
    }
  }

  const duplicate = existingLogs.find(
    (l) => l.id !== targetLogId && l.dietCardId === dietCard.id && l.logDate === logDate,
  );
  if (duplicate) {
    throw new Error(`A daily diet log for ${logDate} already exists on this Diet Card.`);
  }
}

// ---------------------------------------------------------------------------
// 3. Doctor Consultation 1-Calendar-Month Free Window & Renewal Fee Rules
// ---------------------------------------------------------------------------

export function resolveFirstConsultationAnchorDate(params: {
  patient: Pick<Patient, 'id' | 'firstConsultationDate'>;
  appointments: Pick<Appointment, 'id' | 'patientId' | 'appointmentType' | 'appointmentDate' | 'status'>[];
}): string | null {
  if (params.patient.firstConsultationDate && isValidIsoDate(params.patient.firstConsultationDate)) {
    return params.patient.firstConsultationDate;
  }
  const completedConsultDates = params.appointments
    .filter(
      (a) =>
        a.patientId === params.patient.id &&
        a.appointmentType === 'Doctor Consultation' &&
        a.status === 'Completed' &&
        isValidIsoDate(a.appointmentDate),
    )
    .map((a) => a.appointmentDate)
    .sort();

  return completedConsultDates[0] ?? null;
}

/**
 * Evaluates consultation fee eligibility against exact ONE CALENDAR MONTH entitlement:
 * - Non-Doctor Consultation appointments -> Not Applicable (0 fee)
 * - No completed anchor consultation yet -> Free First Month (0 fee)
 * - appointmentDate <= addCalendarMonthsIso(anchorDate, 1) -> Free First Month (0 fee)
 * - appointmentDate > addCalendarMonthsIso(anchorDate, 1) -> Renewal Fee (doctor.renewalFeePaisa)
 */
export function evaluateConsultationEntitlement(params: {
  appointmentType: Appointment['appointmentType'];
  appointmentDate: string;
  patient: Pick<Patient, 'id' | 'firstConsultationDate'>;
  appointments: Pick<Appointment, 'id' | 'patientId' | 'appointmentType' | 'appointmentDate' | 'status'>[];
  doctor?: Pick<Doctor, 'id' | 'consultationFeePaisa' | 'renewalFeePaisa'> | null;
}): ConsultationEntitlementResult {
  const { appointmentType, appointmentDate, patient, appointments, doctor } = params;

  if (!isValidIsoDate(appointmentDate)) {
    throw new Error(`Invalid appointmentDate "${appointmentDate}". Expected YYYY-MM-DD.`);
  }

  if (appointmentType !== 'Doctor Consultation') {
    return {
      anchorDate: null,
      freeWindowEndDate: null,
      feePolicyApplied: 'Not Applicable',
      consultationFeePaisa: 0,
      isFreeFirstMonth: false,
    };
  }

  const anchorDate = resolveFirstConsultationAnchorDate({ patient, appointments });
  if (!anchorDate) {
    const freeUntil = addCalendarMonthsIso(appointmentDate, 1);
    return {
      anchorDate: appointmentDate,
      freeWindowEndDate: freeUntil,
      feePolicyApplied: 'Free First Month',
      consultationFeePaisa: 0,
      isFreeFirstMonth: true,
    };
  }

  const freeWindowEndDate = addCalendarMonthsIso(anchorDate, 1);
  if (appointmentDate <= freeWindowEndDate) {
    return {
      anchorDate,
      freeWindowEndDate,
      feePolicyApplied: 'Free First Month',
      consultationFeePaisa: 0,
      isFreeFirstMonth: true,
    };
  }

  const renewalFeePaisa = Math.max(0, Math.trunc(doctor?.renewalFeePaisa ?? 0));
  return {
    anchorDate,
    freeWindowEndDate,
    feePolicyApplied: 'Renewal Fee',
    consultationFeePaisa: renewalFeePaisa,
    isFreeFirstMonth: false,
  };
}

/**
 * Preserves historical fee snapshots on existing appointments when doctor fee settings change.
 */
export function getPreservedConsultationFeeSnapshot(
  appointment: Pick<Appointment, 'feePolicyApplied' | 'consultationFeePaisa'>,
): { feePolicyApplied: Appointment['feePolicyApplied']; consultationFeePaisa: number } {
  return {
    feePolicyApplied: appointment.feePolicyApplied ?? 'Not Applicable',
    consultationFeePaisa: appointment.consultationFeePaisa ?? 0,
  };
}

// ---------------------------------------------------------------------------
// 4. 45-Day Treatment Payment Deadline & Authorized Extension Rules
// ---------------------------------------------------------------------------

export function evaluatePaymentDeadline(params: {
  netPackagePaisa: number;
  verifiedPaymentsPaisa: number;
  verifiedRefundsPaisa: number;
  startDate: string;
  paymentDeadlineDate?: string | null;
  originalPaymentDeadlineDate?: string | null;
  asOfDate: string;
  deadlineDays?: number;
}): PaymentDeadlineStatus {
  const {
    netPackagePaisa,
    verifiedPaymentsPaisa,
    verifiedRefundsPaisa,
    startDate,
    paymentDeadlineDate,
    originalPaymentDeadlineDate,
    asOfDate,
    deadlineDays = PAYMENT_DEADLINE_DAYS,
  } = params;

  if (!isValidIsoDate(asOfDate)) {
    throw new Error(`Invalid asOfDate "${asOfDate}". Expected YYYY-MM-DD.`);
  }

  const defaultDeadline = calculatePaymentDeadlineDate(startDate, deadlineDays);
  const originalDeadlineDate =
    originalPaymentDeadlineDate && isValidIsoDate(originalPaymentDeadlineDate)
      ? originalPaymentDeadlineDate
      : defaultDeadline;
  const deadlineDate =
    paymentDeadlineDate && isValidIsoDate(paymentDeadlineDate)
      ? paymentDeadlineDate
      : originalDeadlineDate;

  const remainingBalancePaisa = calculateRemainingBalancePaisa({
    netPackagePaisa,
    verifiedPaymentsPaisa,
    verifiedRefundsPaisa,
  });

  const daysRemaining = diffCalendarDaysIso(asOfDate, deadlineDate);
  const isOverdue = remainingBalancePaisa > 0 && asOfDate > deadlineDate;
  const isExtended = deadlineDate > originalDeadlineDate;

  return {
    deadlineDate,
    originalDeadlineDate,
    asOfDate,
    daysRemaining,
    remainingBalancePaisa,
    isOverdue,
    isExtended,
  };
}

export function validatePaymentDeadlineExtension(params: {
  actor: Pick<UserRecord, 'id' | 'role' | 'permissions' | 'isMainAdmin' | 'status'>;
  currentDeadlineDate: string;
  nextDeadlineDate: string;
  reason: string;
}): {
  previousDeadlineDate: string;
  nextDeadlineDate: string;
  reason: string;
  extendedBy: string;
} {
  const { actor, currentDeadlineDate, nextDeadlineDate, reason } = params;

  const authorized =
    isSuperAdmin(actor) ||
    hasPermission(actor, 'payments.verify') ||
    hasPermission(actor, 'settings.manage');

  if (!authorized) {
    throw new Error(
      'Forbidden: Extending a patient payment deadline requires payment verification or administrative authority.',
    );
  }
  if (!isValidIsoDate(currentDeadlineDate) || !isValidIsoDate(nextDeadlineDate)) {
    throw new Error('Valid YYYY-MM-DD deadline dates are required.');
  }
  if (nextDeadlineDate <= currentDeadlineDate) {
    throw new Error(
      `Extended deadline (${nextDeadlineDate}) must be later than current deadline (${currentDeadlineDate}).`,
    );
  }
  const trimmedReason = reason.trim();
  if (trimmedReason.length < 5) {
    throw new Error('Payment deadline extension reason (minimum 5 characters) is required.');
  }

  return {
    previousDeadlineDate: currentDeadlineDate,
    nextDeadlineDate,
    reason: trimmedReason,
    extendedBy: actor.id,
  };
}

// ---------------------------------------------------------------------------
// 5. Multi-Service Financial Balance & Consultation Payment Helpers
// ---------------------------------------------------------------------------

export function computeServiceBalancePaisa(params: {
  netChargePaisa: number;
  verifiedPaymentsPaisa: number;
  pendingPaymentsPaisa?: number;
  verifiedRefundsPaisa: number;
}): {
  netChargePaisa: number;
  verifiedPaymentsPaisa: number;
  pendingPaymentsPaisa: number;
  verifiedRefundsPaisa: number;
  remainingBalancePaisa: number;
} {
  const remainingBalancePaisa = calculateRemainingBalancePaisa({
    netPackagePaisa: params.netChargePaisa,
    verifiedPaymentsPaisa: params.verifiedPaymentsPaisa,
    verifiedRefundsPaisa: params.verifiedRefundsPaisa,
  });
  return {
    netChargePaisa: params.netChargePaisa,
    verifiedPaymentsPaisa: params.verifiedPaymentsPaisa,
    pendingPaymentsPaisa: params.pendingPaymentsPaisa ?? 0,
    verifiedRefundsPaisa: params.verifiedRefundsPaisa,
    remainingBalancePaisa,
  };
}

export function validateConsultationPaymentCandidate(params: {
  appointment: Pick<
    Appointment,
    'id' | 'patientId' | 'appointmentType' | 'feePolicyApplied' | 'consultationFeePaisa' | 'status'
  >;
  patientId: string;
  verifiedPaymentsPaisa: number;
  pendingPaymentsPaisa: number;
  verifiedRefundsPaisa: number;
  amountPaisa: number;
}): { feeDueBeforePaisa: number } {
  const {
    appointment,
    patientId,
    verifiedPaymentsPaisa,
    pendingPaymentsPaisa,
    verifiedRefundsPaisa,
    amountPaisa,
  } = params;

  if (appointment.patientId !== patientId) {
    throw new Error('Selected consultation appointment does not belong to this patient.');
  }
  if (appointment.appointmentType !== 'Doctor Consultation') {
    throw new Error('Consultation billing applies only to Doctor Consultation appointments.');
  }
  if (appointment.status === 'Cancelled' || appointment.status === 'No Show') {
    throw new Error(`Cannot record consultation payment for a ${appointment.status} appointment.`);
  }

  const feePaisa = Math.max(0, appointment.consultationFeePaisa ?? 0);
  if (feePaisa === 0 || appointment.feePolicyApplied === 'Free First Month') {
    throw new Error(
      'This Doctor Consultation is covered under Free First Month or fee waiver (৳0 due).',
    );
  }

  const feeDueBeforePaisa = calculateRemainingBalancePaisa({
    netPackagePaisa: feePaisa,
    verifiedPaymentsPaisa,
    verifiedRefundsPaisa,
  });
  const effectiveDueAfterPending = Math.max(0, feeDueBeforePaisa - pendingPaymentsPaisa);

  if (effectiveDueAfterPending <= 0) {
    throw new Error(
      'Consultation renewal fee has already been paid or has a pending verification payment covering the full fee.',
    );
  }
  if (amountPaisa > effectiveDueAfterPending) {
    throw new Error(
      `Consultation payment exceeds remaining fee due (max payable: ৳${(effectiveDueAfterPending / 100).toLocaleString('en-US')}).`,
    );
  }

  return { feeDueBeforePaisa };
}
