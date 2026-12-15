import { addCalendarDaysIso } from './date.ts';
import { computeEndTime } from './scheduling.ts';
import type { EecpSession, EecpTreatment, SessionStatus, TreatmentStatus } from './types.ts';

export const EECP_TOTAL_SESSIONS = 35 as const;
export const EECP_TOTAL_SESSIONS_V2 = 36 as const;
export const DETOX_MIN_SESSIONS = 20 as const;
export const DETOX_MAX_SESSIONS = 25 as const;
export const PAYMENT_DEADLINE_DAYS = 45 as const;
export const FREE_CONSULTATION_DAYS = 30 as const;

export function getTreatmentProtocolVersion(
  treatment?: Pick<EecpTreatment, 'protocolVersion' | 'totalSessionsTarget'> | null,
): 1 | 2 {
  if (!treatment) return 2;
  if (treatment.protocolVersion === 1 || treatment.protocolVersion === 2) {
    return treatment.protocolVersion;
  }
  return treatment.totalSessionsTarget >= EECP_TOTAL_SESSIONS_V2 ? 2 : 1;
}

export function getTreatmentTargetSessions(
  treatment?: Pick<EecpTreatment, 'protocolVersion' | 'totalSessionsTarget'> | null,
): 35 | 36 {
  if (!treatment) return EECP_TOTAL_SESSIONS_V2;
  return treatment.totalSessionsTarget >= EECP_TOTAL_SESSIONS_V2 ||
    treatment.protocolVersion === 2
    ? EECP_TOTAL_SESSIONS_V2
    : EECP_TOTAL_SESSIONS;
}

export function getExpectedEecpSessionDurationMinutes(
  sessionNumber: number,
  protocolVersion: 1 | 2 = 2,
): number {
  if (protocolVersion === 1) {
    return 60;
  }
  if (sessionNumber === 1) return 20;
  if (sessionNumber === 2) return 40;
  return 60;
}

export function computeExpectedEecpEndTime(
  startTime: string,
  sessionNumber: number,
  protocolVersion: 1 | 2 = 2,
): { durationMinutes: number; endTime: string } {
  const durationMinutes = getExpectedEecpSessionDurationMinutes(sessionNumber, protocolVersion);
  return {
    durationMinutes,
    endTime: computeEndTime(startTime, durationMinutes),
  };
}

export function calculatePaymentDeadlineDate(
  startDateIso: string,
  days: number = PAYMENT_DEADLINE_DAYS,
): string {
  return addCalendarDaysIso(startDateIso, days);
}

export function assertValidSessionNumber(
  sessionNumber: number,
  maxSessions: number = EECP_TOTAL_SESSIONS,
): void {
  if (!Number.isInteger(sessionNumber) || sessionNumber < 1 || sessionNumber > maxSessions) {
    throw new Error(`Session number must be an integer between 1 and ${maxSessions}.`);
  }
}

export function getValidCompletedSessions(sessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[]) {
  return sessions.filter((s) => s.status === 'Completed');
}

export function countCompletedProgress(
  sessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[],
  targetSessions: number = EECP_TOTAL_SESSIONS,
): number {
  const completed = getValidCompletedSessions(sessions);
  const uniqueNumbers = new Set(completed.map((s) => s.sessionNumber));
  return Math.min(uniqueNumbers.size, targetSessions);
}

export function validateSessionStateTransition(params: {
  existingSessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[];
  targetSessionId?: string;
  sessionNumber: number;
  nextStatus: SessionStatus;
  targetSessions?: 35 | 36;
}): void {
  const {
    existingSessions,
    targetSessionId,
    sessionNumber,
    nextStatus,
    targetSessions = EECP_TOTAL_SESSIONS,
  } = params;
  assertValidSessionNumber(sessionNumber, targetSessions);

  if (nextStatus === 'Completed') {
    const duplicate = existingSessions.find(
      (s) =>
        s.id !== targetSessionId &&
        s.status === 'Completed' &&
        s.sessionNumber === sessionNumber,
    );
    if (duplicate) {
      throw new Error(
        `Session #${sessionNumber} is already recorded as Completed for this treatment.`,
      );
    }

    const otherCompletedCount = existingSessions.filter(
      (s) => s.id !== targetSessionId && s.status === 'Completed',
    ).length;

    if (otherCompletedCount >= targetSessions) {
      throw new Error(`A treatment cannot exceed ${targetSessions} completed EECP sessions.`);
    }
  }
}

export function validateTreatmentCompletion(params: {
  nextStatus: TreatmentStatus;
  sessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[];
  targetSessions?: 35 | 36;
}): void {
  const { nextStatus, sessions, targetSessions = EECP_TOTAL_SESSIONS } = params;
  if (nextStatus === 'Completed') {
    const completedCount = countCompletedProgress(sessions, targetSessions);
    if (completedCount < targetSessions) {
      throw new Error(
        `Treatment cannot be marked Completed until ${targetSessions} valid Completed sessions exist (currently ${completedCount}/${targetSessions}).`,
      );
    }
  }
}

export function formatProgressLabel(
  completedCount: number,
  targetSessions: number = EECP_TOTAL_SESSIONS,
): string {
  const bounded = Math.max(0, Math.min(targetSessions, Math.trunc(completedCount)));
  return `${bounded}/${targetSessions}`;
}
