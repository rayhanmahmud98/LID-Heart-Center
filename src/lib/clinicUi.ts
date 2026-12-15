import { formatBdt } from '../shared/money.ts';
import { getTreatmentTargetSessions } from '../shared/eecpRules.ts';
import { evaluateConsultationEntitlement } from '../shared/serviceRules.ts';
import type {
  Appointment,
  AppointmentServiceType,
  ConsultationEntitlementResult,
  DietAdherenceStatus,
  Doctor,
  EecpTreatment,
  Patient,
  ServiceEnrollment,
} from '../shared/types.ts';

export const DIET_ADHERENCE_LABELS: Record<DietAdherenceStatus, string> = {
  Followed: 'Following Plan',
  Partial: 'Partially Following',
  Missed: 'Not Following',
};

export const DIET_REVIEW_STATUS_LABELS: Record<
  'Pending' | 'Reviewed' | 'Needs Adjustment',
  string
> = {
  Pending: 'Pending Review',
  Reviewed: 'Reviewed',
  'Needs Adjustment': 'Review Required',
};

export const SERVICE_TYPE_LABELS: Record<AppointmentServiceType, string> = {
  EECP: 'EECP Therapy',
  DETOX: 'Detox Medicine',
  DIET_CARD: 'Diet Card',
  CONSULTATION: 'Doctor Consultation',
};

export interface AppointmentTypeMeta {
  type: Appointment['appointmentType'];
  label: string;
  serviceType: AppointmentServiceType | null;
  requiresMachine: boolean;
  supportsSessionNumber: boolean;
  supportsServiceEnrollment: boolean;
  supportsDoctorSelection: boolean;
  defaultDurationMinutes: number;
}

export const APPOINTMENT_TYPE_OPTIONS: AppointmentTypeMeta[] = [
  {
    type: 'EECP Session',
    label: 'EECP Session',
    serviceType: 'EECP',
    requiresMachine: true,
    supportsSessionNumber: true,
    supportsServiceEnrollment: true,
    supportsDoctorSelection: true,
    defaultDurationMinutes: 60,
  },
  {
    type: 'Detox Session',
    label: 'Detox Session',
    serviceType: 'DETOX',
    requiresMachine: false,
    supportsSessionNumber: true,
    supportsServiceEnrollment: true,
    supportsDoctorSelection: true,
    defaultDurationMinutes: 45,
  },
  {
    type: 'Doctor Consultation',
    label: 'Doctor Consultation',
    serviceType: 'CONSULTATION',
    requiresMachine: false,
    supportsSessionNumber: false,
    supportsServiceEnrollment: false,
    supportsDoctorSelection: true,
    defaultDurationMinutes: 30,
  },
  {
    type: 'Diet Card Follow-up',
    label: 'Diet Card Follow-up',
    serviceType: 'DIET_CARD',
    requiresMachine: false,
    supportsSessionNumber: false,
    supportsServiceEnrollment: true,
    supportsDoctorSelection: true,
    defaultDurationMinutes: 30,
  },
  {
    type: 'Follow-up',
    label: 'General Follow-up (Legacy)',
    serviceType: null,
    requiresMachine: false,
    supportsSessionNumber: false,
    supportsServiceEnrollment: false,
    supportsDoctorSelection: true,
    defaultDurationMinutes: 30,
  },
];

export function getAppointmentTypeMeta(
  appointmentType: Appointment['appointmentType'],
): AppointmentTypeMeta {
  return (
    APPOINTMENT_TYPE_OPTIONS.find((item) => item.type === appointmentType) ??
    APPOINTMENT_TYPE_OPTIONS[0]
  );
}

export function getServiceBadgeClasses(serviceType: AppointmentServiceType | string | null | undefined): string {
  switch (serviceType) {
    case 'EECP':
      return 'bg-red-50 text-[#DC2626] border-red-200';
    case 'DETOX':
      return 'bg-teal-50 text-teal-800 border-teal-200';
    case 'DIET_CARD':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'CONSULTATION':
      return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export function getDietAdherenceBadgeClasses(status: DietAdherenceStatus): string {
  switch (status) {
    case 'Followed':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'Partial':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'Missed':
      return 'bg-red-50 text-[#DC2626] border-red-200';
  }
}

export function formatEecpProgressText(
  treatment: Pick<EecpTreatment, 'completedSessionsCount' | 'totalSessionsTarget' | 'protocolVersion'>,
): { completed: number; target: number; pct: number; label: string } {
  const target = getTreatmentTargetSessions(treatment);
  const completed = Math.min(treatment.completedSessionsCount, target);
  const pct = target > 0 ? Math.min(100, Math.round((completed / target) * 100)) : 0;
  return {
    completed,
    target,
    pct,
    label: `${completed}/${target}`,
  };
}

export function formatEnrollmentTargetLabel(
  enrollment: Pick<ServiceEnrollment, 'serviceType' | 'completedSessionsCount' | 'targetSessions' | 'protocolVersion'>,
): string {
  if (enrollment.serviceType === 'EECP') {
    const target = enrollment.targetSessions ?? (enrollment.protocolVersion === 1 ? 35 : 36);
    return `${enrollment.completedSessionsCount}/${target} sessions`;
  }
  if (enrollment.serviceType === 'DETOX') {
    const target = enrollment.targetSessions ?? 20;
    return `${enrollment.completedSessionsCount}/${target} sessions`;
  }
  return 'Daily diet card tracking';
}

export interface ConsultationBookingPreview {
  entitlement: ConsultationEntitlementResult;
  headline: string;
  detail: string;
  payablePaisa: number;
}

export function buildConsultationBookingPreview(params: {
  appointmentType: Appointment['appointmentType'];
  appointmentDate: string;
  patient?: Pick<Patient, 'id' | 'firstConsultationDate'> | null;
  appointments: Pick<Appointment, 'id' | 'patientId' | 'appointmentType' | 'appointmentDate' | 'status'>[];
  doctor?: Pick<Doctor, 'id' | 'name' | 'consultationFeePaisa' | 'renewalFeePaisa'> | null;
  feeWaived?: boolean;
}): ConsultationBookingPreview | null {
  const { appointmentType, appointmentDate, patient, appointments, doctor, feeWaived } = params;
  if (appointmentType !== 'Doctor Consultation' || !patient || !appointmentDate) {
    return null;
  }

  const entitlement = evaluateConsultationEntitlement({
    appointmentType,
    appointmentDate,
    patient,
    appointments,
    doctor,
  });

  if (entitlement.isFreeFirstMonth) {
    return {
      entitlement,
      headline: 'Free First Month Consultation (৳0)',
      detail: entitlement.freeWindowEndDate
        ? `Covered inside 1-calendar-month window through ${entitlement.freeWindowEndDate}.`
        : 'First consultation free month window starts on completion.',
      payablePaisa: 0,
    };
  }

  if (feeWaived) {
    return {
      entitlement,
      headline: `Renewal Fee Waived (৳0 instead of ${formatBdt(entitlement.consultationFeePaisa)})`,
      detail: `1-month free window ended ${entitlement.freeWindowEndDate}; authorized waiver applied.`,
      payablePaisa: 0,
    };
  }

  return {
    entitlement,
    headline: `Renewal Fee Applicable: ${formatBdt(entitlement.consultationFeePaisa)}`,
    detail: entitlement.freeWindowEndDate
      ? `Initial 1-month free window ended ${entitlement.freeWindowEndDate}${doctor ? ` · ${doctor.name}` : ''}.`
      : 'Renewal fee applies per selected doctor fee schedule.',
    payablePaisa: entitlement.consultationFeePaisa,
  };
}

export function isNavHrefActive(
  currentPathname: string,
  currentSearch: string,
  targetTo: string,
): boolean {
  const [targetPath, targetQuery = ''] = targetTo.split('?');
  if (targetQuery) {
    if (currentPathname !== targetPath) return false;
    const currentParams = new URLSearchParams(currentSearch);
    const targetParams = new URLSearchParams(targetQuery);
    for (const [k, v] of targetParams.entries()) {
      if (currentParams.get(k) !== v) return false;
    }
    return true;
  }
  if (targetPath === '/') {
    return currentPathname === '/';
  }
  if (targetPath === '/appointments') {
    const params = new URLSearchParams(currentSearch);
    return currentPathname === '/appointments' && !params.get('type');
  }
  if (targetPath === '/doctors') {
    return currentPathname === '/doctors';
  }
  if (targetPath === '/eecp') {
    return currentPathname === '/eecp';
  }
  return currentPathname === targetPath || currentPathname.startsWith(`${targetPath}/`);
}
