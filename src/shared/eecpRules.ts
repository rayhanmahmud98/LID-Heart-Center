import type { EecpSession, SessionStatus, TreatmentStatus } from './types.ts';

export const EECP_TOTAL_SESSIONS = 35 as const;

export function assertValidSessionNumber(sessionNumber: number): void {
  if (!Number.isInteger(sessionNumber) || sessionNumber < 1 || sessionNumber > EECP_TOTAL_SESSIONS) {
    throw new Error(`Session number must be an integer between 1 and ${EECP_TOTAL_SESSIONS}.`);
  }
}

export function getValidCompletedSessions(sessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[]) {
  return sessions.filter((s) => s.status === 'Completed');
}

export function countCompletedProgress(sessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[]): number {
  const completed = getValidCompletedSessions(sessions);
  const uniqueNumbers = new Set(completed.map((s) => s.sessionNumber));
  return Math.min(uniqueNumbers.size, EECP_TOTAL_SESSIONS);
}

export function validateSessionStateTransition(params: {
  existingSessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[];
  targetSessionId?: string;
  sessionNumber: number;
  nextStatus: SessionStatus;
}): void {
  const { existingSessions, targetSessionId, sessionNumber, nextStatus } = params;
  assertValidSessionNumber(sessionNumber);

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

    if (otherCompletedCount >= EECP_TOTAL_SESSIONS) {
      throw new Error(`A treatment cannot exceed ${EECP_TOTAL_SESSIONS} completed EECP sessions.`);
    }
  }
}

export function validateTreatmentCompletion(params: {
  nextStatus: TreatmentStatus;
  sessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[];
}): void {
  const { nextStatus, sessions } = params;
  if (nextStatus === 'Completed') {
    const completedCount = countCompletedProgress(sessions);
    if (completedCount < EECP_TOTAL_SESSIONS) {
      throw new Error(
        `Treatment cannot be marked Completed until ${EECP_TOTAL_SESSIONS} valid Completed sessions exist (currently ${completedCount}/${EECP_TOTAL_SESSIONS}).`,
      );
    }
  }
}

export function formatProgressLabel(completedCount: number): string {
  const bounded = Math.max(0, Math.min(EECP_TOTAL_SESSIONS, Math.trunc(completedCount)));
  return `${bounded}/${EECP_TOTAL_SESSIONS}`;
}
