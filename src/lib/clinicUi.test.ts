import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildConsultationBookingPreview,
  DIET_ADHERENCE_LABELS,
  DIET_REVIEW_STATUS_LABELS,
  formatEecpProgressText,
  formatEnrollmentTargetLabel,
  getAppointmentTypeMeta,
  isNavHrefActive,
} from './clinicUi.ts';

test('Diet adherence and review status display mappings cover all backend statuses', () => {
  assert.equal(DIET_ADHERENCE_LABELS.Followed, 'Following Plan');
  assert.equal(DIET_ADHERENCE_LABELS.Partial, 'Partially Following');
  assert.equal(DIET_ADHERENCE_LABELS.Missed, 'Not Following');
  assert.equal(DIET_REVIEW_STATUS_LABELS['Needs Adjustment'], 'Review Required');
});

test('Appointment type metadata correctly distinguishes machine vs non-machine services', () => {
  assert.equal(getAppointmentTypeMeta('EECP Session').requiresMachine, true);
  assert.equal(getAppointmentTypeMeta('Detox Session').requiresMachine, false);
  assert.equal(getAppointmentTypeMeta('Doctor Consultation').requiresMachine, false);
  assert.equal(getAppointmentTypeMeta('Diet Card Follow-up').requiresMachine, false);
});

test('EECP progress formatter honors 35-session v1 and 36-session v2 protocols dynamically', () => {
  const v1 = formatEecpProgressText({
    completedSessionsCount: 35,
    totalSessionsTarget: 35,
    protocolVersion: 1,
  });
  assert.equal(v1.label, '35/35');
  assert.equal(v1.pct, 100);

  const v2 = formatEecpProgressText({
    completedSessionsCount: 18,
    totalSessionsTarget: 36,
    protocolVersion: 2,
  });
  assert.equal(v2.label, '18/36');
  assert.equal(v2.pct, 50);

  assert.equal(
    formatEnrollmentTargetLabel({
      serviceType: 'DETOX',
      completedSessionsCount: 12,
      targetSessions: 25,
      protocolVersion: 2,
    }),
    '12/25 sessions',
  );
});

test('Consultation booking preview calculates free first month vs renewal fee and waiver', () => {
  const doctor = {
    id: 'doc-1',
    name: 'Dr. Mahmudul Hasan',
    consultationFeePaisa: 120000,
    renewalFeePaisa: 80000,
  };
  const patient = { id: 'pat-1', firstConsultationDate: '2026-01-10' };

  const insideWindow = buildConsultationBookingPreview({
    appointmentType: 'Doctor Consultation',
    appointmentDate: '2026-02-10',
    patient,
    appointments: [],
    doctor,
  });
  assert.ok(insideWindow);
  assert.equal(insideWindow.payablePaisa, 0);
  assert.match(insideWindow.headline, /Free First Month/);

  const outsideWindow = buildConsultationBookingPreview({
    appointmentType: 'Doctor Consultation',
    appointmentDate: '2026-02-11',
    patient,
    appointments: [],
    doctor,
  });
  assert.ok(outsideWindow);
  assert.equal(outsideWindow.payablePaisa, 80000);
  assert.match(outsideWindow.headline, /Renewal Fee Applicable/);

  const waived = buildConsultationBookingPreview({
    appointmentType: 'Doctor Consultation',
    appointmentDate: '2026-02-11',
    patient,
    appointments: [],
    doctor,
    feeWaived: true,
  });
  assert.ok(waived);
  assert.equal(waived.payablePaisa, 0);
  assert.match(waived.headline, /Waived/);
});

test('isNavHrefActive matches query-parameterized appointment sub-routes accurately', () => {
  assert.equal(isNavHrefActive('/appointments', '', '/appointments'), true);
  assert.equal(isNavHrefActive('/appointments', '?type=Detox+Session', '/appointments'), false);
  assert.equal(
    isNavHrefActive('/appointments', '?type=Detox+Session', '/appointments?type=Detox+Session'),
    true,
  );
  assert.equal(
    isNavHrefActive('/appointments', '?type=Detox+Session', '/appointments?type=EECP+Session'),
    false,
  );
  assert.equal(isNavHrefActive('/doctors/fees', '', '/doctors'), false);
  assert.equal(isNavHrefActive('/doctors/fees', '', '/doctors/fees'), true);
});
