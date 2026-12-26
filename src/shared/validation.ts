import { z } from 'zod';

export const bdPhoneRegex = /^(\+?88)?01[3-9]\d{8}$/;

export function normalizeBdPhone(raw: string): string {
  const cleaned = raw.trim().replace(/[\s()-]+/g, '');
  if (/^\+8801[3-9]\d{8}$/.test(cleaned)) {
    return cleaned.slice(3);
  }
  if (/^8801[3-9]\d{8}$/.test(cleaned)) {
    return cleaned.slice(2);
  }
  return cleaned;
}

export const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export const seminarCreateSchema = z.object({
  title: z.string().trim().min(3, 'Title is required').max(180),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  time: z.string().trim().min(2, 'Time is required').max(40),
  venue: z.string().trim().min(3, 'Venue is required').max(180),
  speaker: z.string().trim().min(2, 'Speaker is required').max(120),
  organizer: z.string().trim().min(2, 'Organizer is required').max(120),
  status: z.enum(['Upcoming', 'Ongoing', 'Completed', 'Cancelled']).default('Upcoming'),
  description: z.string().trim().max(1000).default(''),
});

export const seminarRegistrationSchema = z.object({
  seminarId: z.string().min(1, 'Seminar is required'),
  fullName: z.string().trim().min(2, 'Full name is required').max(140),
  phone: z.string().trim().regex(bdPhoneRegex, 'Enter a valid Bangladesh phone (e.g., 017XXXXXXXX)'),
  age: z.coerce.number().int().min(12, 'Minimum age 12').max(115, 'Maximum age 115'),
  gender: z.enum(['Male', 'Female', 'Other', 'Not Collected']).default('Not Collected'),
  areaThana: z.string().trim().min(2, 'Area/Thana is required').max(100),
  reportedHeartCondition: z.string().trim().max(300).default(''),
  attendanceStatus: z.enum(['Registered', 'Attended', 'Absent']).default('Registered'),
  registrationSource: z.string().trim().min(2).max(80).default('Seminar Desk'),
  leadStatus: z
    .enum([
      'New Lead',
      'Contacted',
      'Follow-up Required',
      'Consultation Booked',
      'Converted to Patient',
      'Not Interested',
    ])
    .default('New Lead'),
  followUpDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  followUpNotes: z.string().trim().max(500).default(''),
  assignedStaffId: z.string().nullable().optional(),
});

export const patientCreateSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(140),
  phone: z.string().trim().regex(bdPhoneRegex, 'Enter a valid Bangladesh mobile number'),
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  age: z.coerce.number().int().min(1).max(120),
  gender: z.enum(['Male', 'Female', 'Other']),
  address: z.string().trim().min(3, 'Address is required').max(300),
  areaThana: z.string().trim().min(2, 'Area/Thana is required').max(100),
  emergencyContact: z.string().trim().min(5, 'Emergency contact is required').max(140),
  registrationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  registrationSource: z.string().trim().min(2).max(80),
  referralSource: z.string().trim().max(120).default('Direct Walk-in'),
  assignedDoctorId: z.string().nullable().optional(),
  medicalHistory: z.string().trim().max(1500).default(''),
  existingConditions: z.string().trim().max(800).default(''),
  currentMedications: z.string().trim().max(800).default(''),
  allergies: z.string().trim().max(500).default('None reported'),
  clinicalNotes: z.string().trim().max(1500).default(''),
  status: z
    .enum(['Active', 'Treatment Completed', 'On Hold', 'Discontinued', 'Archived'])
    .default('Active'),
});

export const treatmentCreateSchema = z.object({
  patientId: z.string().min(1, 'Patient is required'),
  packageFeeBdt: z.coerce.number().min(0, 'Package fee must be non-negative'),
  discountBdt: z.coerce.number().min(0, 'Discount must be non-negative').default(0),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  assignedDoctorId: z.string().nullable().optional(),
  protocolVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  targetSessions: z.union([z.literal(35), z.literal(36)]).optional(),
  notes: z.string().trim().max(1000).default(''),
});

export const serviceEnrollmentCreateSchema = z.object({
  patientId: z.string().min(1, 'Patient is required'),
  serviceType: z.enum(['EECP', 'DETOX', 'DIET_CARD']),
  assignedDoctorId: z.string().nullable().optional(),
  packageFeeBdt: z.coerce.number().min(0, 'Package fee must be non-negative'),
  discountBdt: z.coerce.number().min(0, 'Discount must be non-negative').default(0),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  targetSessions: z.coerce.number().int().min(1).max(36).nullable().optional(),
  protocolVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  notes: z.string().trim().max(1000).default(''),
});

export const serviceEnrollmentUpdateSchema = z.object({
  assignedDoctorId: z.string().nullable().optional(),
  expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  targetSessions: z.coerce.number().int().min(20).max(25).optional(),
  status: z.enum(['Planned', 'Active', 'On Hold', 'Completed', 'Discontinued']).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const eecpSessionSchema = z.object({
  treatmentId: z.string().min(1),
  sessionNumber: z.coerce.number().int().min(1).max(36),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format').optional(),
  machineId: z.string().min(1, 'Machine/Bed is required'),
  preBp: z.string().trim().max(30).default(''),
  postBp: z.string().trim().max(30).default(''),
  prePulse: z.coerce.number().int().min(30).max(220).nullable().optional(),
  postPulse: z.coerce.number().int().min(30).max(220).nullable().optional(),
  dsRatio: z.string().trim().max(30).default(''),
  operatorId: z.string().nullable().optional(),
  doctorId: z.string().nullable().optional(),
  notes: z.string().trim().max(1000).default(''),
  status: z.enum(['Scheduled', 'In Progress', 'Completed', 'Cancelled', 'Missed']),
  correctionReason: z.string().trim().max(400).optional(),
});

export const appointmentCreateSchema = z.object({
  patientId: z.string().min(1, 'Patient is required'),
  treatmentId: z.string().nullable().optional(),
  serviceEnrollmentId: z.string().nullable().optional(),
  machineId: z.string().nullable().optional(),
  cabinId: z.string().nullable().optional(),
  staffId: z.string().nullable().optional(),
  doctorId: z.string().nullable().optional(),
  doctorRecordId: z.string().nullable().optional(),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format'),
  durationMinutes: z.coerce.number().int().min(10).max(240).optional(),
  appointmentType: z
    .enum(['EECP Session', 'Detox Session', 'Doctor Consultation', 'Diet Card Follow-up', 'Follow-up'])
    .default('EECP Session'),
  serviceType: z.enum(['EECP', 'DETOX', 'DIET_CARD', 'CONSULTATION']).optional(),
  sessionNumber: z.coerce.number().int().min(1).max(36).nullable().optional(),
  feeWaived: z.boolean().optional(),
  feeWaiverReason: z.string().trim().max(400).optional(),
  notes: z.string().trim().max(600).default(''),
});

export const paymentCreateSchema = z.object({
  patientId: z.string().min(1, 'Patient is required'),
  treatmentId: z.string().nullable().optional(),
  serviceEnrollmentId: z.string().nullable().optional(),
  appointmentId: z.string().nullable().optional(),
  serviceType: z.enum(['EECP', 'DETOX', 'DIET_CARD', 'CONSULTATION']).optional(),
  paymentDatetime: z.string().min(1, 'Payment date & time is required'),
  amountBdt: z.coerce.number().positive('Amount must be greater than zero'),
  paymentMethod: z.enum(['Cash', 'bKash/MFS', 'Nagad/MFS', 'Bank Transfer', 'Card/POS', 'Other']),
  providerType: z.enum(['Bank', 'MFS']).nullable().optional(),
  providerId: z.string().nullable().optional(),
  externalTrxId: z.string().trim().max(100).default(''),
  maskedSenderAccount: z.string().trim().max(60).default(''),
  remarks: z.string().trim().max(500).default(''),
  confirmCashImmediately: z.boolean().optional(),
});

export const refundCreateSchema = z.object({
  patientId: z.string().min(1),
  treatmentId: z.string().nullable().optional(),
  serviceEnrollmentId: z.string().nullable().optional(),
  appointmentId: z.string().nullable().optional(),
  serviceType: z.enum(['EECP', 'DETOX', 'DIET_CARD', 'CONSULTATION']).optional(),
  paymentId: z.string().nullable().optional(),
  refundDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountBdt: z.coerce.number().positive('Refund amount must be positive'),
  refundMethod: z.enum(['Cash', 'bKash/MFS', 'Nagad/MFS', 'Bank Transfer', 'Card/POS', 'Other']),
  reason: z.string().trim().min(5, 'Refund reason is required').max(500),
});

export const expenseCreateSchema = z.object({
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  category: z.string().trim().min(2, 'Expense category is required').max(120).optional(),
  categoryId: z.string().nullable().optional(),
  description: z.string().trim().min(3, 'Description is required').max(300),
  amountBdt: z.coerce.number().positive('Amount must be positive'),
  paymentMethod: z.enum(['Cash', 'bKash/MFS', 'Nagad/MFS', 'Bank Transfer', 'Card/POS', 'Other']),
  cashSource: z.enum(['Counter Cash', 'Petty Cash']).default('Counter Cash'),
  paidTo: z.string().trim().min(2, 'Recipient is required').max(140),
  payeePhone: z
    .string()
    .trim()
    .max(30)
    .default('')
    .refine((v) => v === '' || /^[0-9+\-\s()]{6,25}$/.test(v), 'Enter a valid payee phone number'),
  reference: z.string().trim().max(120).default(''),
  notes: z.string().trim().max(500).default(''),
});

export const bankProviderSchema = z.object({
  bankName: z.string().trim().min(2, 'Bank name is required').max(120),
  accountName: z.string().trim().min(2, 'Account name is required').max(140),
  accountNumber: z.string().trim().min(4, 'Account number is required').max(40),
  branch: z.string().trim().min(2, 'Branch is required').max(120),
  routingNumber: z.string().trim().max(30).default(''),
  accountType: z.string().trim().min(2).max(50).default('Current'),
  status: z.enum(['Active', 'Inactive']).default('Active'),
  notes: z.string().trim().max(400).default(''),
});

export const mfsProviderSchema = z.object({
  providerName: z.string().trim().min(2, 'Provider name is required').max(80),
  accountName: z.string().trim().min(2, 'Account name is required').max(140),
  accountNumber: z.string().trim().min(6, 'Merchant/Account number is required').max(30),
  accountType: z.string().trim().min(2).max(50).default('Merchant'),
  status: z.enum(['Active', 'Inactive']).default('Active'),
  notes: z.string().trim().max(400).default(''),
});

export const userCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  phone: z.string().trim().regex(bdPhoneRegex, 'Enter a valid Bangladesh phone number'),
  role: z.enum(['ADMIN', 'MANAGER', 'EMPLOYEE']),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  permissions: z.array(z.string()).optional(),
});

export const secondarySuperAdminCreateSchema = z.object({
  name: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(160),
  phone: z.string().trim().regex(bdPhoneRegex, 'Enter a valid Bangladesh phone number'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  confirmPassword: z.string().min(1, 'Please confirm the password.').max(128),
});

export const staffCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().regex(bdPhoneRegex, 'Enter a valid Bangladesh phone number'),
  email: z.string().trim().email().or(z.literal('')).default(''),
  department: z.string().trim().min(2).max(80),
  designation: z.string().trim().min(2).max(80),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  employmentStatus: z.enum(['Active', 'On Leave', 'Resigned', 'Terminated']).default('Active'),
  salaryBdt: z.coerce.number().min(0).default(0),
  userId: z.string().nullable().optional(),
  notes: z.string().trim().max(500).default(''),
});

export const detoxEnrollmentSchema = z.object({
  patientId: z.string().min(1, 'Patient is required'),
  assignedDoctorId: z.string().nullable().optional(),
  targetSessions: z.coerce.number().int().min(20).max(25),
  packageFeeBdt: z.coerce.number().min(0),
  discountBdt: z.coerce.number().min(0).default(0),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(1000).default(''),
});

export const detoxSessionSchema = z.object({
  enrollmentId: z.string().min(1).optional(),
  sessionNumber: z.coerce.number().int().min(1).max(25),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format').optional(),
  durationMinutes: z.coerce.number().int().min(10).max(300).optional(),
  cabinId: z.string().nullable().optional(),
  doctorId: z.string().nullable().optional(),
  staffId: z.string().nullable().optional(),
  detoxRegimen: z.string().trim().max(400).default(''),
  vitalsNotes: z.string().trim().max(400).default(''),
  notes: z.string().trim().max(1000).default(''),
  status: z.enum(['Scheduled', 'In Progress', 'Completed', 'Cancelled', 'Missed']),
  correctionReason: z.string().trim().max(400).optional(),
});

export const dietCardCreateSchema = z.object({
  enrollmentId: z.string().min(1).optional(),
  patientId: z.string().min(1),
  assignedDoctorId: z.string().min(1, 'Assigned clinician is required'),
  title: z.string().trim().min(2).max(160),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reviewDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  mealPlan: z.record(z.string(), z.unknown()).optional(),
  breakfast: z.string().trim().max(500).optional(),
  lunch: z.string().trim().max(500).optional(),
  dinner: z.string().trim().max(500).optional(),
  snacks: z.string().trim().max(500).optional(),
  recommendedFoods: z.string().trim().max(600).optional(),
  foodsToAvoid: z.string().trim().max(600).optional(),
  dietaryRestrictions: z.string().trim().max(600).default(''),
  clinicalGoals: z.string().trim().max(600).default(''),
  packageFeeBdt: z.coerce.number().min(0).optional(),
  discountBdt: z.coerce.number().min(0).optional(),
  notes: z.string().trim().max(1000).default(''),
});

export const dietDailyLogSchema = z.object({
  dietCardId: z.string().min(1).optional(),
  logDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  adherenceStatus: z.enum(['Followed', 'Partial', 'Missed']),
  mealsSummary: z.record(z.string(), z.unknown()).default({}),
  weightKgTenths: z.coerce.number().int().min(100).max(3500).nullable().optional(),
  weightKg: z.coerce.number().min(10).max(350).nullable().optional(),
  bpReading: z.string().trim().max(30).default(''),
  symptomsNotes: z.string().trim().max(600).default(''),
  notes: z.string().trim().max(600).default(''),
  reviewStatus: z.enum(['Pending', 'Reviewed', 'Needs Adjustment']).optional(),
  reviewNotes: z.string().trim().max(600).optional(),
});

export const doctorManageSchema = z.object({
  name: z.string().trim().min(2).max(140),
  phone: z.string().trim().regex(bdPhoneRegex, 'Enter a valid Bangladesh phone number'),
  specialization: z.string().trim().min(2).max(120).default('Cardiology'),
  qualification: z.string().trim().max(200).default(''),
  bmdcNumber: z.string().trim().max(80).default(''),
  workingDays: z.string().trim().max(160).default(''),
  workingHours: z.string().trim().max(160).default(''),
  consultationFeeBdt: z.coerce.number().min(0).default(0),
  renewalFeeBdt: z.coerce.number().min(0).default(0),
  availability: z.string().trim().max(200).default('Sat–Thu Clinic Hours'),
  defaultCabinId: z.string().nullable().optional(),
  staffProfileId: z.string().nullable().optional(),
  status: z.enum(['Active', 'Inactive']).default('Active'),
  notes: z.string().trim().max(500).default(''),
});

export const cabinManageSchema = z.object({
  cabinNumber: z.string().trim().min(2).max(30),
  cabinName: z.string().trim().min(2).max(120),
  cabinType: z.enum(['EECP', 'Consultation', 'Detox', 'General']).default('General'),
  status: z.enum(['Available', 'Occupied', 'Maintenance', 'Inactive']).default('Available'),
  notes: z.string().trim().max(400).default(''),
});

export const machineManageSchema = z.object({
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(2).max(120),
  room: z.string().trim().max(120).default(''),
  cabinId: z.string().nullable().optional(),
  model: z.string().trim().max(120).default(''),
  serialNumber: z.string().trim().max(120).default(''),
  status: z.enum(['Available', 'In Use', 'Maintenance', 'Inactive']).default('Available'),
  notes: z.string().trim().max(400).default(''),
});

export const expenseCategoryManageSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(300).default(''),
  status: z.enum(['Active', 'Inactive']).default('Active'),
});

export const paymentDeadlineExtensionSchema = z.object({
  nextDeadlineDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(5, 'Extension reason must be at least 5 characters').max(400),
});
