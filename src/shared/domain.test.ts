import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bdtToPaisa,
  calculateNetOperatingCashPaisa,
  calculateNetPackagePaisa,
  calculateRemainingBalancePaisa,
  formatBdt,
  numberToWordsBDT,
} from './money.ts';
import {
  countCompletedProgress,
  formatProgressLabel,
  validateSessionStateTransition,
  validateTreatmentCompletion,
} from './eecpRules.ts';
import { assertUserModificationAllowed, ROLE_DEFAULT_PERMISSIONS } from './rbac.ts';
import {
  getDhakaDateIso,
  getDhakaDatetimeLocalIso,
  getDhakaYear,
  nextSequenceFromCodes,
} from './date.ts';
import { validateAppointmentSlot } from './scheduling.ts';
import { normalizeBdPhone } from './validation.ts';
import type { Appointment, EecpSession, UserRecord } from './types.ts';

test('money arithmetic uses exact integer paisa without float drift', () => {
  const fee = bdtToPaisa('95000.50');
  const discount = bdtToPaisa('5000.25');
  const net = calculateNetPackagePaisa(fee, discount);
  assert.equal(net, 9000025);
  assert.equal(formatBdt(net), '৳90,000.25');

  const remaining = calculateRemainingBalancePaisa({
    netPackagePaisa: net,
    verifiedPaymentsPaisa: bdtToPaisa(40000),
    verifiedRefundsPaisa: bdtToPaisa(2000),
  });
  assert.equal(remaining, 5200025);
  assert.equal(formatBdt(remaining), '৳52,000.25');

  const netCash = calculateNetOperatingCashPaisa({
    verifiedCollectionsPaisa: bdtToPaisa(250000),
    verifiedRefundsPaisa: bdtToPaisa(10000),
    approvedExpensesPaisa: bdtToPaisa(90000),
  });
  assert.equal(netCash, bdtToPaisa(150000));
  assert.equal(numberToWordsBDT(bdtToPaisa(35000)), 'Thirty Five Thousand Taka Only');
});

test('EECP 35-session business rules enforce progress, uniqueness, and completion gate', () => {
  const sessions: Pick<EecpSession, 'id' | 'sessionNumber' | 'status'>[] = [
    { id: 's1', sessionNumber: 1, status: 'Completed' },
    { id: 's2', sessionNumber: 2, status: 'Cancelled' },
    { id: 's3', sessionNumber: 3, status: 'Missed' },
    { id: 's4', sessionNumber: 4, status: 'Scheduled' },
  ];

  // Only Completed counts
  assert.equal(countCompletedProgress(sessions), 1);
  assert.equal(formatProgressLabel(countCompletedProgress(sessions)), '1/35');

  // Duplicate completed session number blocked
  assert.throws(() => {
    validateSessionStateTransition({
      existingSessions: sessions,
      sessionNumber: 1,
      nextStatus: 'Completed',
    });
  }, /already recorded as Completed/);

  // Invalid session number > 35 blocked
  assert.throws(() => {
    validateSessionStateTransition({
      existingSessions: sessions,
      sessionNumber: 36,
      nextStatus: 'Completed',
    });
  }, /between 1 and 35/);

  // Cannot complete treatment before 35 completed sessions
  assert.throws(() => {
    validateTreatmentCompletion({ nextStatus: 'Completed', sessions });
  }, /until 35 valid Completed sessions/);

  // 35 distinct completed sessions allow treatment completion
  const fullSessions = Array.from({ length: 35 }, (_, i) => ({
    id: `s-${i + 1}`,
    sessionNumber: i + 1,
    status: 'Completed' as const,
  }));
  assert.equal(countCompletedProgress(fullSessions), 35);
  assert.doesNotThrow(() => {
    validateTreatmentCompletion({ nextStatus: 'Completed', sessions: fullSessions });
  });
});

test('RBAC prevents non-Main-Admin from modifying, deactivating, or demoting Main Admin', () => {
  const mainAdmin: UserRecord = {
    id: 'u-main',
    userCode: 'USR-001',
    name: 'Dr. Mahmudul Hasan',
    email: 'owner@lidheartcenter.com',
    phone: '01711000001',
    role: 'MAIN_ADMIN',
    permissions: ROLE_DEFAULT_PERMISSIONS.MAIN_ADMIN,
    isMainAdmin: true,
    status: 'Active',
    createdAt: '2026-01-01T00:00:00Z',
    lastLogin: null,
  };
  const systemAdmin: UserRecord = {
    id: 'u-sys',
    userCode: 'USR-002',
    name: 'Tariqul Islam',
    email: 'sysadmin@lidheartcenter.com',
    phone: '01711000002',
    role: 'SYSTEM_ADMIN',
    permissions: ROLE_DEFAULT_PERMISSIONS.SYSTEM_ADMIN,
    isMainAdmin: false,
    status: 'Active',
    createdAt: '2026-01-01T00:00:00Z',
    lastLogin: null,
  };

  assert.throws(() => {
    assertUserModificationAllowed({
      actor: systemAdmin,
      target: mainAdmin,
      allUsers: [mainAdmin, systemAdmin],
      nextStatus: 'Inactive',
    });
  }, /Main Admin/);

  assert.throws(() => {
    assertUserModificationAllowed({
      actor: mainAdmin,
      target: mainAdmin,
      allUsers: [mainAdmin, systemAdmin],
      nextRole: 'SYSTEM_ADMIN',
    });
  }, /last active Main Admin/);
});

test('Appointment conflict checker prevents machine, patient, staff overlap and out-of-hours booking', () => {
  const existing: Appointment[] = [
    {
      id: 'apt-1',
      appointmentCode: 'APT-0001',
      patientId: 'pat-1',
      patientName: 'Abdul Karim',
      patientCode: 'LHC-P-0001',
      treatmentId: 'trt-1',
      machineId: 'm-1',
      machineName: 'EECP Bed 01',
      staffId: 'stf-1',
      staffName: 'Nusrat Jahan',
      doctorId: 'doc-1',
      doctorName: 'Dr. Farhana Rahman',
      appointmentDate: '2026-12-10',
      startTime: '10:00',
      endTime: '11:00',
      durationMinutes: 60,
      appointmentType: 'EECP Session',
      status: 'Scheduled',
      notes: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];
  const settings = { operatingHoursStart: '08:00', operatingHoursEnd: '21:00' };

  assert.throws(() => {
    validateAppointmentSlot({
      candidate: {
        patientId: 'pat-2',
        machineId: 'm-1',
        appointmentDate: '2026-12-10',
        startTime: '10:30',
        durationMinutes: 60,
      },
      existingAppointments: existing,
      settings,
    });
  }, /Machine conflict/);

  assert.throws(() => {
    validateAppointmentSlot({
      candidate: {
        patientId: 'pat-1',
        machineId: 'm-2',
        appointmentDate: '2026-12-10',
        startTime: '10:00',
        durationMinutes: 60,
      },
      existingAppointments: existing,
      settings,
    });
  }, /Patient conflict/);

  assert.throws(() => {
    validateAppointmentSlot({
      candidate: {
        patientId: 'pat-2',
        machineId: 'm-2',
        appointmentDate: '2026-12-10',
        startTime: '20:30',
        durationMinutes: 60,
      },
      existingAppointments: existing,
      settings,
    });
  }, /outside clinic operating hours/);

  const valid = validateAppointmentSlot({
    candidate: {
      patientId: 'pat-2',
      machineId: 'm-1',
      appointmentDate: '2026-12-10',
      startTime: '11:00',
      durationMinutes: 60,
    },
    existingAppointments: existing,
    settings,
  });
  assert.equal(valid.endTime, '12:00');
});

test('Dhaka date formatting and non-monotonic code sequence helpers handle gaps safely', () => {
  const today = getDhakaDateIso(0);
  const tomorrow = getDhakaDateIso(1);
  const dateTime = getDhakaDatetimeLocalIso();
  const year = getDhakaYear();

  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(tomorrow, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(today, tomorrow);
  assert.match(dateTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal(year, Number(today.slice(0, 4)));

  assert.equal(nextSequenceFromCodes([]), 1);
  assert.equal(nextSequenceFromCodes([], 1001), 1001);
  assert.equal(
    nextSequenceFromCodes(['LHC-P-1001', 'LHC-P-1018', 'LHC-P-1009'], 1001),
    1019,
  );
  assert.equal(
    nextSequenceFromCodes(['LHC-RCP-2026-0001', 'LHC-RCP-2026-0008']),
    9,
  );
});

test('Bangladesh phone normalization canonicalizes +880, 880, spaced, and 01X formats', () => {
  assert.equal(normalizeBdPhone('01711880101'), '01711880101');
  assert.equal(normalizeBdPhone('+8801711880101'), '01711880101');
  assert.equal(normalizeBdPhone('8801711880101'), '01711880101');
  assert.equal(normalizeBdPhone(' +880 1711-880101 '), '01711880101');
});

