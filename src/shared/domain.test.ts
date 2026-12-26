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
  calculatePaymentDeadlineDate,
  computeExpectedEecpEndTime,
  countCompletedProgress,
  EECP_TOTAL_SESSIONS_V2,
  formatProgressLabel,
  getExpectedEecpSessionDurationMinutes,
  validateSessionStateTransition,
  validateTreatmentCompletion,
} from './eecpRules.ts';
import {
  assertUserModificationAllowed,
  CANONICAL_ROLES,
  getDefaultPermissionsForRole,
  hasPermission,
  normalizePermissions,
  ROLE_DEFAULT_PERMISSIONS,
  SUPER_ADMIN_ONLY_PERMISSIONS,
  toCanonicalRole,
} from './rbac.ts';
import {
  computeServiceBalancePaisa,
  countDetoxCompletedProgress,
  evaluateConsultationEntitlement,
  evaluatePaymentDeadline,
  getPreservedConsultationFeeSnapshot,
  validateConsultationPaymentCandidate,
  validateDetoxCompletion,
  validateDetoxSessionTransition,
  validateDetoxTargetSessions,
  validateDietCardInput,
  validateDietDailyLogInput,
  validatePaymentDeadlineExtension,
} from './serviceRules.ts';
import {
  getDhakaDateIso,
  getDhakaDatetimeLocalIso,
  getDhakaYear,
  nextSequenceFromCodes,
} from './date.ts';
import { validateAppointmentSlot } from './scheduling.ts';
import { normalizeBdPhone } from './validation.ts';
import type { Appointment, Doctor, EecpSession, Patient, UserRecord } from './types.ts';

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

test('RBAC prevents non-Super-Admin from modifying, deactivating, or demoting Super Admin', () => {
  const superAdmin: UserRecord = {
    id: 'u-main',
    userCode: 'USR-001',
    name: 'Dr. Mahmudul Hasan',
    email: 'owner@lidheartcenter.com',
    phone: '01711000001',
    role: 'SUPER_ADMIN',
    legacyRole: 'MAIN_ADMIN',
    permissions: ROLE_DEFAULT_PERMISSIONS.SUPER_ADMIN,
    isMainAdmin: true,
    status: 'Active',
    createdAt: '2026-01-01T00:00:00Z',
    lastLogin: null,
  };
  const adminUser: UserRecord = {
    id: 'u-sys',
    userCode: 'USR-002',
    name: 'Tariqul Islam',
    email: 'sysadmin@lidheartcenter.com',
    phone: '01711000002',
    role: 'ADMIN',
    legacyRole: 'SYSTEM_ADMIN',
    permissions: ROLE_DEFAULT_PERMISSIONS.ADMIN,
    isMainAdmin: false,
    status: 'Active',
    createdAt: '2026-01-01T00:00:00Z',
    lastLogin: null,
  };

  assert.throws(() => {
    assertUserModificationAllowed({
      actor: adminUser,
      target: superAdmin,
      allUsers: [superAdmin, adminUser],
      nextStatus: 'Inactive',
    });
  }, /Super Admin/);

  assert.throws(() => {
    assertUserModificationAllowed({
      actor: superAdmin,
      target: superAdmin,
      allUsers: [superAdmin, adminUser],
      nextRole: 'ADMIN',
    });
  }, /cannot change your own role/i);

  // Even a peer Secondary Super Admin cannot demote/deactivate the Primary Super Admin
  const secondarySuperAdmin: UserRecord = {
    ...adminUser,
    id: 'u-sec-sa',
    userCode: 'USR-003',
    role: 'SUPER_ADMIN',
    isMainAdmin: false,
    permissions: ROLE_DEFAULT_PERMISSIONS.SUPER_ADMIN,
  };
  assert.throws(() => {
    assertUserModificationAllowed({
      actor: secondarySuperAdmin,
      target: superAdmin,
      allUsers: [superAdmin, secondarySuperAdmin, adminUser],
      nextRole: 'ADMIN',
    });
  }, /Primary Super Admin/);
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

test('Phase 1 canonical role mapping converts legacy 7 roles to exact 4 roles', () => {
  assert.equal(toCanonicalRole('MAIN_ADMIN'), 'SUPER_ADMIN');
  assert.equal(toCanonicalRole('SUPER_ADMIN'), 'SUPER_ADMIN');
  assert.equal(toCanonicalRole('SYSTEM_ADMIN'), 'ADMIN');
  assert.equal(toCanonicalRole('ADMIN'), 'ADMIN');
  assert.equal(toCanonicalRole('CLINIC_MANAGER'), 'MANAGER');
  assert.equal(toCanonicalRole('MANAGER'), 'MANAGER');
  assert.equal(toCanonicalRole('RECEPTIONIST'), 'EMPLOYEE');
  assert.equal(toCanonicalRole('ACCOUNTANT'), 'EMPLOYEE');
  assert.equal(toCanonicalRole('DOCTOR'), 'EMPLOYEE');
  assert.equal(toCanonicalRole('EECP_OPERATOR'), 'EMPLOYEE');
  assert.equal(toCanonicalRole('EMPLOYEE'), 'EMPLOYEE');
});

test('Phase 1 EECP v2 36-session rules, 20/40/60 durations, and 45-day payment deadline', () => {
  assert.equal(EECP_TOTAL_SESSIONS_V2, 36);
  assert.equal(getExpectedEecpSessionDurationMinutes(1, 2), 20);
  assert.equal(getExpectedEecpSessionDurationMinutes(2, 2), 40);
  assert.equal(getExpectedEecpSessionDurationMinutes(3, 2), 60);
  assert.equal(getExpectedEecpSessionDurationMinutes(36, 2), 60);
  assert.equal(getExpectedEecpSessionDurationMinutes(1, 1), 60);

  assert.equal(calculatePaymentDeadlineDate('2026-12-01'), '2027-01-15');
  assert.equal(calculatePaymentDeadlineDate('2026-01-15'), '2026-03-01');
  assert.throws(() => calculatePaymentDeadlineDate('invalid'), /Expected valid YYYY-MM-DD/);

  const v2Sessions35 = Array.from({ length: 35 }, (_, i) => ({
    id: `v2-${i + 1}`,
    sessionNumber: i + 1,
    status: 'Completed' as const,
  }));

  assert.doesNotThrow(() => {
    validateSessionStateTransition({
      existingSessions: v2Sessions35,
      sessionNumber: 36,
      nextStatus: 'Completed',
      targetSessions: 36,
    });
  });

  assert.throws(() => {
    validateTreatmentCompletion({
      nextStatus: 'Completed',
      sessions: v2Sessions35,
      targetSessions: 36,
    });
  }, /until 36 valid Completed sessions/);

  const v2Sessions36 = [
    ...v2Sessions35,
    { id: 'v2-36', sessionNumber: 36, status: 'Completed' as const },
  ];
  assert.doesNotThrow(() => {
    validateTreatmentCompletion({
      nextStatus: 'Completed',
      sessions: v2Sessions36,
      targetSessions: 36,
    });
  });
});

test('Phase 2 RBAC enforces 4 canonical roles, legacy permission preservation, and owner-only restrictions', () => {
  assert.deepEqual(CANONICAL_ROLES, ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EMPLOYEE']);

  // Legacy Accountant vs Receptionist individual permissions preserved under EMPLOYEE canonical role
  const accountantPerms = getDefaultPermissionsForRole('EMPLOYEE', 'ACCOUNTANT');
  const receptionistPerms = getDefaultPermissionsForRole('EMPLOYEE', 'RECEPTIONIST');
  assert.ok(accountantPerms.includes('payments.verify'));
  assert.ok(accountantPerms.includes('expenses.approve'));
  assert.ok(!receptionistPerms.includes('payments.verify'));
  assert.ok(!receptionistPerms.includes('expenses.approve'));

  // Explicitly delegated owner-catalog permissions are now PRESERVED by normalizePermissions
  // (assignment authorization is enforced by assertPermissionAssignmentAllowed on write,
  //  so explicit grants from the Primary Super Admin actually persist and take effect).
  const normalizedAdmin = normalizePermissions(['patients.view', ...SUPER_ADMIN_ONLY_PERMISSIONS], 'ADMIN');
  for (const ownerPerm of SUPER_ADMIN_ONLY_PERMISSIONS) {
    assert.ok(normalizedAdmin.includes(ownerPerm), `Expected explicit ${ownerPerm} preserved for ADMIN`);
  }

  const superAdmin: UserRecord = {
    id: 'u-sa',
    userCode: 'USR-001',
    name: 'Owner',
    email: 'owner@lidheartcenter.com',
    phone: '01711000001',
    role: 'SUPER_ADMIN',
    permissions: getDefaultPermissionsForRole('SUPER_ADMIN'),
    isMainAdmin: true,
    status: 'Active',
    createdAt: '2026-01-01T00:00:00Z',
    lastLogin: null,
  };
  const admin: UserRecord = {
    id: 'u-adm',
    userCode: 'USR-002',
    name: 'Admin',
    email: 'admin@lidheartcenter.com',
    phone: '01711000002',
    role: 'ADMIN',
    permissions: getDefaultPermissionsForRole('ADMIN'),
    isMainAdmin: false,
    status: 'Active',
    createdAt: '2026-01-01T00:00:00Z',
    lastLogin: null,
  };
  const employee: UserRecord = {
    id: 'u-emp',
    userCode: 'USR-003',
    name: 'Staff',
    email: 'staff@lidheartcenter.com',
    phone: '01711000003',
    role: 'EMPLOYEE',
    permissions: getDefaultPermissionsForRole('EMPLOYEE', 'RECEPTIONIST'),
    isMainAdmin: false,
    status: 'Active',
    createdAt: '2026-01-01T00:00:00Z',
    lastLogin: null,
  };

  assert.equal(hasPermission(superAdmin, 'doctors.manage'), true);
  assert.equal(hasPermission(admin, 'doctors.manage'), false);

  // ADMIN cannot modify their own permissions (self-modification blocked)
  assert.throws(() => {
    assertUserModificationAllowed({
      actor: admin,
      target: admin,
      allUsers: [superAdmin, admin, employee],
      nextPermissions: ['users.view'],
    });
  }, /cannot modify your own permissions/i);

  // ADMIN cannot modify another ADMIN
  const otherAdmin: UserRecord = { ...admin, id: 'u-adm-2', email: 'admin2@lidheartcenter.com' };
  assert.throws(() => {
    assertUserModificationAllowed({
      actor: admin,
      target: otherAdmin,
      allUsers: [superAdmin, admin, otherAdmin, employee],
      nextPermissions: ['users.view'],
    });
  }, /Only a Super Admin may manage Admin/);

  assert.throws(() => {
    assertUserModificationAllowed({
      actor: admin,
      target: employee,
      allUsers: [superAdmin, admin, employee],
      nextPermissions: ['patients.view', 'eecp.manage_machines'],
    });
  }, /owner master-catalog permission/);

  // Only SUPER_ADMIN can edit ADMIN
  assert.doesNotThrow(() => {
    assertUserModificationAllowed({
      actor: superAdmin,
      target: admin,
      allUsers: [superAdmin, admin, employee],
      nextPermissions: ['users.view', 'patients.view'],
    });
  });
});

test('Phase 2 EECP v2 session durations, Detox 20-25 flexible rules, and Diet Card validation', () => {
  assert.deepEqual(computeExpectedEecpEndTime('09:00', 1, 2), { durationMinutes: 20, endTime: '09:20' });
  assert.deepEqual(computeExpectedEecpEndTime('10:00', 2, 2), { durationMinutes: 40, endTime: '10:40' });
  assert.deepEqual(computeExpectedEecpEndTime('11:00', 3, 2), { durationMinutes: 60, endTime: '12:00' });
  assert.deepEqual(computeExpectedEecpEndTime('11:00', 1, 1), { durationMinutes: 60, endTime: '12:00' });

  // Detox target must be 20..25
  assert.throws(() => validateDetoxTargetSessions(19), /between 20 and 25/);
  assert.throws(() => validateDetoxTargetSessions(26), /between 20 and 25/);
  assert.doesNotThrow(() => validateDetoxTargetSessions(20));
  assert.doesNotThrow(() => validateDetoxTargetSessions(25));

  // Detox supports flexible durations (e.g., 35 min and 90 min) while rejecting duplicate Completed or invalid order
  const detoxSessions = [
    { id: 'd1', sessionNumber: 1, status: 'Completed' as const },
    { id: 'd2', sessionNumber: 2, status: 'Cancelled' as const },
  ];
  assert.equal(countDetoxCompletedProgress(detoxSessions, 22), 1);
  assert.doesNotThrow(() =>
    validateDetoxSessionTransition({
      existingSessions: detoxSessions,
      sessionNumber: 2,
      nextStatus: 'Completed',
      targetSessions: 22,
      startTime: '09:00',
      endTime: '09:35',
    }),
  );
  assert.doesNotThrow(() =>
    validateDetoxSessionTransition({
      existingSessions: detoxSessions,
      sessionNumber: 3,
      nextStatus: 'Completed',
      targetSessions: 22,
      startTime: '14:00',
      endTime: '15:30',
    }),
  );
  assert.throws(
    () =>
      validateDetoxSessionTransition({
        existingSessions: detoxSessions,
        sessionNumber: 1,
        nextStatus: 'Completed',
        targetSessions: 22,
        startTime: '10:00',
        endTime: '10:45',
      }),
    /already recorded as Completed/,
  );
  assert.throws(
    () =>
      validateDetoxSessionTransition({
        existingSessions: detoxSessions,
        sessionNumber: 4,
        nextStatus: 'Scheduled',
        targetSessions: 22,
        startTime: '11:00',
        endTime: '10:30',
      }),
    /strictly after start time/,
  );
  assert.throws(
    () =>
      validateDetoxCompletion({
        nextStatus: 'Completed',
        sessions: detoxSessions,
        targetSessions: 20,
      }),
    /until 20 valid Completed sessions/,
  );

  // Diet Card and unique daily log validation
  const activePatient: Pick<Patient, 'id' | 'status'> = { id: 'pat-1', status: 'Active' };
  const archivedPatient: Pick<Patient, 'id' | 'status'> = { id: 'pat-arch', status: 'Archived' };
  const activeDoctor: Pick<Doctor, 'id' | 'status'> = { id: 'doc-1', status: 'Active' };
  assert.throws(
    () =>
      validateDietCardInput({
        patient: archivedPatient,
        doctor: activeDoctor,
        title: 'Heart Healthy Plan',
        startDate: '2026-12-01',
        mealPlan: { breakfast: 'Oats' },
      }),
    /Archived/,
  );
  assert.throws(
    () =>
      validateDietCardInput({
        patient: activePatient,
        doctor: activeDoctor,
        title: 'Heart Healthy Plan',
        startDate: '2026-12-10',
        reviewDate: '2026-12-05',
        mealPlan: { breakfast: 'Oats' },
      }),
    /cannot be earlier than start date/,
  );
  assert.doesNotThrow(() =>
    validateDietCardInput({
      patient: activePatient,
      doctor: activeDoctor,
      title: 'Heart Healthy Plan',
      startDate: '2026-12-01',
      reviewDate: '2026-12-15',
      mealPlan: { breakfast: 'Oats' },
    }),
  );

  const card = { id: 'dc-1', startDate: '2026-12-01', endDate: '2026-12-31', status: 'Active' as const };
  assert.throws(
    () =>
      validateDietDailyLogInput({
        dietCard: card,
        existingLogs: [{ id: 'l1', dietCardId: 'dc-1', logDate: '2026-12-05' }],
        logDate: '2026-12-05',
        adherenceStatus: 'Followed',
      }),
    /already exists/,
  );
  assert.throws(
    () =>
      validateDietDailyLogInput({
        dietCard: card,
        existingLogs: [],
        logDate: '2026-11-30',
        adherenceStatus: 'Followed',
      }),
    /cannot precede Diet Card start date/,
  );
});

test('Phase 2 consultation 1-calendar-month window & 45-day payment deadline rules handle edge cases accurately', () => {
  const doctor: Pick<Doctor, 'id' | 'consultationFeePaisa' | 'renewalFeePaisa'> = {
    id: 'doc-1',
    consultationFeePaisa: bdtToPaisa(1500),
    renewalFeePaisa: bdtToPaisa(1000),
  };

  // Jan 1 -> Feb 1 inclusive free; Feb 2 renewal
  const jan1Patient = { id: 'p-jan1', firstConsultationDate: '2026-01-01' };
  assert.equal(
    evaluateConsultationEntitlement({
      appointmentType: 'Doctor Consultation',
      appointmentDate: '2026-02-01',
      patient: jan1Patient,
      appointments: [],
      doctor,
    }).feePolicyApplied,
    'Free First Month',
  );
  const feb2 = evaluateConsultationEntitlement({
    appointmentType: 'Doctor Consultation',
    appointmentDate: '2026-02-02',
    patient: jan1Patient,
    appointments: [],
    doctor,
  });
  assert.equal(feb2.feePolicyApplied, 'Renewal Fee');
  assert.equal(feb2.consultationFeePaisa, bdtToPaisa(1000));

  // Month-end & leap-year clamping: Jan 31 -> Feb 28 (2025) vs Feb 29 (2024 leap)
  assert.equal(
    evaluateConsultationEntitlement({
      appointmentType: 'Doctor Consultation',
      appointmentDate: '2025-02-28',
      patient: { id: 'p-nonleap', firstConsultationDate: '2025-01-31' },
      appointments: [],
      doctor,
    }).isFreeFirstMonth,
    true,
  );
  assert.equal(
    evaluateConsultationEntitlement({
      appointmentType: 'Doctor Consultation',
      appointmentDate: '2025-03-01',
      patient: { id: 'p-nonleap', firstConsultationDate: '2025-01-31' },
      appointments: [],
      doctor,
    }).isFreeFirstMonth,
    false,
  );
  assert.equal(
    evaluateConsultationEntitlement({
      appointmentType: 'Doctor Consultation',
      appointmentDate: '2024-02-29',
      patient: { id: 'p-leap', firstConsultationDate: '2024-01-31' },
      appointments: [],
      doctor,
    }).isFreeFirstMonth,
    true,
  );

  // Historical fee snapshot preserved
  assert.deepEqual(
    getPreservedConsultationFeeSnapshot({
      feePolicyApplied: 'Renewal Fee',
      consultationFeePaisa: bdtToPaisa(800),
    }),
    { feePolicyApplied: 'Renewal Fee', consultationFeePaisa: bdtToPaisa(800) },
  );

  // 45-day payment deadline + verified-only balance + authorized extension
  const deadlineStatus = evaluatePaymentDeadline({
    netPackagePaisa: bdtToPaisa(70000),
    verifiedPaymentsPaisa: bdtToPaisa(40000),
    verifiedRefundsPaisa: 0,
    startDate: '2026-10-01', // +45 days = 2026-11-15
    asOfDate: '2026-11-20',
  });
  assert.equal(deadlineStatus.deadlineDate, '2026-11-15');
  assert.equal(deadlineStatus.isOverdue, true);
  assert.equal(deadlineStatus.daysRemaining, -5);
  assert.equal(deadlineStatus.remainingBalancePaisa, bdtToPaisa(30000));

  const receptionistActor = {
    id: 'usr-rec-1',
    role: 'EMPLOYEE' as const,
    permissions: getDefaultPermissionsForRole('EMPLOYEE', 'RECEPTIONIST'),
    isMainAdmin: false,
    status: 'Active' as const,
  };
  const accountantActor = {
    id: 'usr-acc-1',
    role: 'EMPLOYEE' as const,
    permissions: getDefaultPermissionsForRole('EMPLOYEE', 'ACCOUNTANT'),
    isMainAdmin: false,
    status: 'Active' as const,
  };

  assert.throws(
    () =>
      validatePaymentDeadlineExtension({
        actor: receptionistActor,
        currentDeadlineDate: '2026-11-15',
        nextDeadlineDate: '2026-11-30',
        reason: 'Patient requested extra time',
      }),
    /Forbidden/,
  );

  const ext = validatePaymentDeadlineExtension({
    actor: accountantActor,
    currentDeadlineDate: '2026-11-15',
    nextDeadlineDate: '2026-11-30',
    reason: 'Approved installment extension by finance',
  });
  assert.equal(ext.nextDeadlineDate, '2026-11-30');
});

test('Phase 3 multi-service balances, consultation billing rules, and cabin/doctor/nullable-machine conflicts', () => {
  // Multi-service balance calculation (Detox / Diet Card)
  const bal = computeServiceBalancePaisa({
    netChargePaisa: bdtToPaisa(45000),
    verifiedPaymentsPaisa: bdtToPaisa(20000),
    pendingPaymentsPaisa: bdtToPaisa(5000),
    verifiedRefundsPaisa: bdtToPaisa(2500),
  });
  assert.equal(bal.remainingBalancePaisa, bdtToPaisa(27500));
  assert.equal(bal.pendingPaymentsPaisa, bdtToPaisa(5000));

  // Consultation payment validation blocks Free First Month / ৳0 due, wrong patient, Cancelled, and overpayment
  assert.throws(
    () =>
      validateConsultationPaymentCandidate({
        appointment: {
          id: 'apt-c1',
          patientId: 'pat-1',
          appointmentType: 'Doctor Consultation',
          feePolicyApplied: 'Free First Month',
          consultationFeePaisa: 0,
          status: 'Completed',
        },
        patientId: 'pat-1',
        verifiedPaymentsPaisa: 0,
        pendingPaymentsPaisa: 0,
        verifiedRefundsPaisa: 0,
        amountPaisa: bdtToPaisa(1000),
      }),
    /Free First Month|fee waiver/,
  );

  assert.throws(
    () =>
      validateConsultationPaymentCandidate({
        appointment: {
          id: 'apt-c2',
          patientId: 'pat-1',
          appointmentType: 'Doctor Consultation',
          feePolicyApplied: 'Renewal Fee',
          consultationFeePaisa: bdtToPaisa(1200),
          status: 'Cancelled',
        },
        patientId: 'pat-1',
        verifiedPaymentsPaisa: 0,
        pendingPaymentsPaisa: 0,
        verifiedRefundsPaisa: 0,
        amountPaisa: bdtToPaisa(1200),
      }),
    /Cancelled/,
  );

  assert.throws(
    () =>
      validateConsultationPaymentCandidate({
        appointment: {
          id: 'apt-c3',
          patientId: 'pat-1',
          appointmentType: 'Doctor Consultation',
          feePolicyApplied: 'Renewal Fee',
          consultationFeePaisa: bdtToPaisa(1200),
          status: 'Scheduled',
        },
        patientId: 'pat-1',
        verifiedPaymentsPaisa: bdtToPaisa(500),
        pendingPaymentsPaisa: bdtToPaisa(300),
        verifiedRefundsPaisa: 0,
        amountPaisa: bdtToPaisa(500), // only 400 remains after pending + verified
      }),
    /exceeds remaining fee due/,
  );

  const validConsultPay = validateConsultationPaymentCandidate({
    appointment: {
      id: 'apt-c3',
      patientId: 'pat-1',
      appointmentType: 'Doctor Consultation',
      feePolicyApplied: 'Renewal Fee',
      consultationFeePaisa: bdtToPaisa(1200),
      status: 'Scheduled',
    },
    patientId: 'pat-1',
    verifiedPaymentsPaisa: bdtToPaisa(500),
    pendingPaymentsPaisa: 0,
    verifiedRefundsPaisa: 0,
    amountPaisa: bdtToPaisa(700),
  });
  assert.equal(validConsultPay.feeDueBeforePaisa, bdtToPaisa(700));

  // Cabin, doctorRecordId, and nullable machineId slot conflict checks
  const settings = { operatingHoursStart: '08:30', operatingHoursEnd: '21:00' };
  const existingAppointments: Appointment[] = [
    {
      id: 'apt-consult-1',
      appointmentCode: 'APT-201',
      patientId: 'pat-1',
      patientName: 'Patient One',
      patientCode: 'LHC-P-1001',
      treatmentId: null,
      serviceEnrollmentId: null,
      machineId: '',
      machineName: '',
      cabinId: 'cab-consult-1',
      cabinNumber: 'CAB-C1',
      staffId: null,
      staffName: null,
      doctorId: 'stf-2',
      doctorRecordId: 'doc-stf-2',
      doctorName: 'Dr. Farhana',
      appointmentDate: '2026-12-20',
      startTime: '10:00',
      endTime: '10:30',
      durationMinutes: 30,
      appointmentType: 'Doctor Consultation',
      serviceType: 'CONSULTATION',
      status: 'Scheduled',
      notes: '',
      createdAt: '2026-12-19T00:00:00Z',
      updatedAt: '2026-12-19T00:00:00Z',
    },
  ];

  // Different patient + different cabin + different doctor with null machineId succeeds concurrently
  const okNonEecp = validateAppointmentSlot({
    candidate: {
      patientId: 'pat-2',
      machineId: null,
      cabinId: 'cab-detox-1',
      doctorRecordId: 'doc-stf-1',
      appointmentDate: '2026-12-20',
      startTime: '10:00',
      durationMinutes: 45,
    },
    existingAppointments,
    settings,
  });
  assert.equal(okNonEecp.endTime, '10:45');

  // Same cabin throws Cabin conflict
  assert.throws(
    () =>
      validateAppointmentSlot({
        candidate: {
          patientId: 'pat-2',
          machineId: null,
          cabinId: 'cab-consult-1',
          doctorRecordId: 'doc-stf-1',
          appointmentDate: '2026-12-20',
          startTime: '10:15',
          durationMinutes: 30,
        },
        existingAppointments,
        settings,
      }),
    /Cabin conflict/,
  );

  // Different cabin + same doctorRecordId throws Doctor conflict
  assert.throws(
    () =>
      validateAppointmentSlot({
        candidate: {
          patientId: 'pat-2',
          machineId: null,
          cabinId: 'cab-detox-1',
          doctorRecordId: 'doc-stf-2',
          appointmentDate: '2026-12-20',
          startTime: '10:15',
          durationMinutes: 30,
        },
        existingAppointments,
        settings,
      }),
    /Doctor conflict/,
  );
});



