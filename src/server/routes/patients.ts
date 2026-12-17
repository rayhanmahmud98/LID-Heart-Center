import crypto from 'node:crypto';
import { Router } from 'express';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import { calculateRemainingBalancePaisa } from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import {
  computeServiceBalancePaisa,
  evaluateConsultationEntitlement,
  evaluatePaymentDeadline,
} from '../../shared/serviceRules.ts';
import type { ServiceEnrollment } from '../../shared/types.ts';
import { normalizeBdPhone, patientCreateSchema } from '../../shared/validation.ts';

class ConflictError extends Error {}

const router = Router();

function matchesEnrollmentPayment(
  enrollment: Pick<ServiceEnrollment, 'id' | 'legacyTreatmentId'>,
  record: { serviceEnrollmentId?: string | null; treatmentId?: string | null },
): boolean {
  if (record.serviceEnrollmentId && record.serviceEnrollmentId === enrollment.id) return true;
  if (
    enrollment.legacyTreatmentId &&
    record.treatmentId &&
    record.treatmentId === enrollment.legacyTreatmentId
  ) {
    return true;
  }
  return false;
}

router.get('/', requireAuth, requirePermission('patients.view', 'Patients'), async (req: AuthenticatedRequest, res) => {
  try {
    const canViewPayments = hasPermission(req.authUser!, 'payments.view');
    const search = String(req.query.q ?? '').trim().toLowerCase();
    const statusFilter = String(req.query.status ?? '').trim();
    const repo = getRepository();

    const data = await repo.withTransaction(async (tx) => {
      const [
        patients,
        treatments,
        serviceEnrollments,
        appointments,
        payments,
        refunds,
        staff,
        doctorsCatalog,
      ] = await Promise.all([
        tx.listPatients(),
        tx.listTreatments(),
        tx.listServiceEnrollments(),
        tx.listAppointments(),
        tx.listPayments(),
        tx.listRefunds(),
        tx.listStaff(),
        tx.listDoctors(),
      ]);

      const doctors = staff.filter(
        (s) =>
          s.department.toLowerCase().includes('cardiology') ||
          s.designation.toLowerCase().includes('doctor') ||
          s.designation.toLowerCase().includes('cardiologist'),
      );

      const enriched = patients
        .filter((p) => {
          if (statusFilter && statusFilter !== 'ALL' && p.status !== statusFilter) return false;
          if (!search) return true;
          return (
            p.patientCode.toLowerCase().includes(search) ||
            p.fullName.toLowerCase().includes(search) ||
            p.phone.toLowerCase().includes(search) ||
            p.areaThana.toLowerCase().includes(search)
          );
        })
        .map((p) => {
          const patTreatments = treatments.filter((t) => t.patientId === p.id);
          const patEnrollments = serviceEnrollments.filter((se) => se.patientId === p.id);
          const patConsultations = appointments.filter(
            (a) =>
              a.patientId === p.id &&
              a.appointmentType === 'Doctor Consultation' &&
              a.status !== 'Cancelled' &&
              a.status !== 'No Show',
          );
          const activeTrt = patTreatments[0] ?? null;
          const verifiedPaidPaisa = payments
            .filter((pay) => pay.patientId === p.id && pay.verificationStatus === 'Verified')
            .reduce((acc, pay) => acc + pay.amountPaisa, 0);
          const verifiedRefundsPaisa = refunds
            .filter((r) => r.patientId === p.id && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);

          const totalEnrollmentNetPaisa =
            patEnrollments.length > 0
              ? patEnrollments.reduce((acc, se) => acc + se.netPackagePaisa, 0)
              : patTreatments.reduce((acc, t) => acc + t.netPackagePaisa, 0);
          const totalConsultationFeesPaisa = patConsultations.reduce(
            (acc, c) => acc + (c.consultationFeePaisa ?? 0),
            0,
          );
          const remainingBalancePaisa = calculateRemainingBalancePaisa({
            netPackagePaisa: totalEnrollmentNetPaisa + totalConsultationFeesPaisa,
            verifiedPaymentsPaisa: verifiedPaidPaisa,
            verifiedRefundsPaisa,
          });

          return {
            ...p,
            activeTreatment: activeTrt,
            serviceEnrollmentsCount: patEnrollments.length,
            activeServices: Array.from(
              new Set(patEnrollments.filter((se) => se.status !== 'Discontinued').map((se) => se.serviceType)),
            ),
            verifiedPaidPaisa: canViewPayments ? verifiedPaidPaisa : null,
            remainingBalancePaisa: canViewPayments ? remainingBalancePaisa : null,
          };
        });

      return { patients: enriched, doctors, doctorsCatalog };
    });

    res.json(data);
  } catch (err) {
    console.error('Patients list error:', err);
    res.status(500).json({ error: 'Unable to load patients.' });
  }
});

router.get('/:id/profile', requireAuth, requirePermission('patients.view', 'Patients'), async (req: AuthenticatedRequest, res) => {
  try {
    const actor = req.authUser!;
    const canViewPayments = hasPermission(actor, 'payments.view');
    const canViewAudit = hasPermission(actor, 'audit.view');
    const canViewSeminars = hasPermission(actor, 'seminars.view');
    const repo = getRepository();
    const id = String(req.params.id);
    const today = getDhakaTodayIso(0);

    const profile = await repo.withTransaction(async (tx) => {
      const patient = await tx.findPatientById(id);
      if (!patient) return null;

      const [
        treatments,
        sessions,
        serviceEnrollments,
        detoxSessions,
        dietCards,
        dietDailyLogs,
        appointments,
        payments,
        installments,
        refunds,
        auditLogs,
        sourceLead,
        staff,
        doctorsCatalog,
        settings,
      ] = await Promise.all([
        tx.listTreatments(),
        tx.listSessions(),
        tx.listServiceEnrollments(id),
        tx.listDetoxSessions(),
        tx.listDietCards(id),
        tx.listDietDailyLogs(),
        tx.listAppointments(),
        tx.listPayments(),
        tx.listInstallments(),
        tx.listRefunds(),
        tx.listAuditLogs(),
        patient.sourceLeadId ? tx.findSeminarRegistrationById(patient.sourceLeadId) : Promise.resolve(null),
        tx.listStaff(),
        tx.listDoctors(),
        tx.getSettings(),
      ]);

      const doctors = staff.filter(
        (s) =>
          s.department.toLowerCase().includes('cardiology') ||
          s.designation.toLowerCase().includes('doctor') ||
          s.designation.toLowerCase().includes('cardiologist'),
      );

      const patTreatments = treatments.filter((t) => t.patientId === id);
      const patSessions = sessions.filter((s) => s.patientId === id);
      const patDetoxSessions = detoxSessions.filter((ds) => ds.patientId === id);
      const patDietCardIds = new Set(dietCards.map((dc) => dc.id));
      const patDietLogs = dietDailyLogs.filter(
        (l) => l.patientId === id || patDietCardIds.has(l.dietCardId),
      );
      const patAppointments = appointments.filter((a) => a.patientId === id);
      const patPayments = payments.filter((p) => p.patientId === id);
      const patInstallments = installments.filter((i) => i.patientId === id);
      const patRefunds = refunds.filter((r) => r.patientId === id);

      const doctorMap = new Map(doctorsCatalog.map((d) => [d.id, d]));
      const assignedDocRecord = patient.assignedDoctorRecordId
        ? doctorMap.get(patient.assignedDoctorRecordId)
        : doctorsCatalog.find((d) => d.legacyStaffId === patient.assignedDoctorId);

      const consultations = patAppointments
        .filter((a) => a.appointmentType === 'Doctor Consultation')
        .map((c) => {
          const paid = patPayments
            .filter((p) => p.appointmentId === c.id && p.verificationStatus === 'Verified')
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const pending = patPayments
            .filter((p) => p.appointmentId === c.id && p.verificationStatus === 'Pending Verification')
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const refunded = patRefunds
            .filter((r) => r.appointmentId === c.id && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          return {
            ...c,
            ...computeServiceBalancePaisa({
              netChargePaisa: c.consultationFeePaisa ?? 0,
              verifiedPaymentsPaisa: paid,
              pendingPaymentsPaisa: pending,
              verifiedRefundsPaisa: refunded,
            }),
          };
        });

      const consultationEntitlement = evaluateConsultationEntitlement({
        appointmentType: 'Doctor Consultation',
        appointmentDate: today,
        patient,
        appointments: patAppointments,
        doctor: assignedDocRecord ?? doctorsCatalog.find((d) => d.status === 'Active') ?? null,
      });

      const serviceBalances = serviceEnrollments.map((se) => {
        const sePayments = patPayments.filter((p) => matchesEnrollmentPayment(se, p));
        const verifiedPaymentsPaisa = sePayments
          .filter((p) => p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const pendingPaymentsPaisa = sePayments
          .filter((p) => p.verificationStatus === 'Pending Verification')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const verifiedRefundsPaisa = patRefunds
          .filter((r) => matchesEnrollmentPayment(se, r) && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);

        const balance = computeServiceBalancePaisa({
          netChargePaisa: se.netPackagePaisa,
          verifiedPaymentsPaisa,
          pendingPaymentsPaisa,
          verifiedRefundsPaisa,
        });
        const paymentDeadlineStatus = evaluatePaymentDeadline({
          netPackagePaisa: se.netPackagePaisa,
          verifiedPaymentsPaisa,
          verifiedRefundsPaisa,
          startDate: se.startDate,
          paymentDeadlineDate: se.paymentDeadlineDate,
          originalPaymentDeadlineDate: se.originalPaymentDeadlineDate,
          asOfDate: today,
          deadlineDays: settings.paymentDeadlineDays ?? 45,
        });
        const doc = se.assignedDoctorId ? doctorMap.get(se.assignedDoctorId) : null;
        return {
          ...se,
          assignedDoctorName: doc?.name ?? patient.assignedDoctorName ?? null,
          ...balance,
          paymentDeadlineStatus,
        };
      });

      const netPackageTotalPaisa =
        serviceEnrollments.length > 0
          ? serviceEnrollments.reduce((acc, se) => acc + se.netPackagePaisa, 0)
          : patTreatments.reduce((acc, t) => acc + t.netPackagePaisa, 0);
      const consultationFeesTotalPaisa = patAppointments
        .filter(
          (a) =>
            a.appointmentType === 'Doctor Consultation' &&
            a.status !== 'Cancelled' &&
            a.status !== 'No Show',
        )
        .reduce((acc, a) => acc + (a.consultationFeePaisa ?? 0), 0);

      const verifiedPaymentsTotalPaisa = patPayments
        .filter((p) => p.verificationStatus === 'Verified')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const pendingPaymentsTotalPaisa = patPayments
        .filter((p) => p.verificationStatus === 'Pending Verification')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const verifiedRefundsTotalPaisa = patRefunds
        .filter((r) => r.verificationStatus === 'Verified')
        .reduce((acc, r) => acc + r.amountPaisa, 0);
      const remainingBalancePaisa = calculateRemainingBalancePaisa({
        netPackagePaisa: netPackageTotalPaisa + consultationFeesTotalPaisa,
        verifiedPaymentsPaisa: verifiedPaymentsTotalPaisa,
        verifiedRefundsPaisa: verifiedRefundsTotalPaisa,
      });

      const relatedIds = new Set([
        id,
        ...patTreatments.map((t) => t.id),
        ...serviceEnrollments.map((se) => se.id),
        ...patDetoxSessions.map((ds) => ds.id),
        ...dietCards.map((dc) => dc.id),
        ...patDietLogs.map((dl) => dl.id),
        ...patPayments.map((p) => p.id),
        ...patSessions.map((s) => s.id),
        ...patAppointments.map((a) => a.id),
        ...patRefunds.map((r) => r.id),
        ...patInstallments.map((i) => i.id),
      ]);
      const activityHistory = auditLogs.filter((l) => relatedIds.has(l.recordId)).slice(0, 80);

      const safeConsultations = canViewPayments
        ? consultations
        : consultations.map((c) => ({
            ...c,
            consultationFeePaisa: null,
            netChargePaisa: null,
            verifiedPaymentsPaisa: null,
            pendingPaymentsPaisa: null,
            verifiedRefundsPaisa: null,
            remainingBalancePaisa: null,
          }));

      const safeServiceBalances = canViewPayments
        ? serviceBalances
        : serviceBalances.map((se) => ({
            ...se,
            packageFeePaisa: 0,
            discountPaisa: 0,
            netPackagePaisa: 0,
            netChargePaisa: null,
            verifiedPaymentsPaisa: null,
            pendingPaymentsPaisa: null,
            verifiedRefundsPaisa: null,
            remainingBalancePaisa: null,
          }));

      const safeTreatments = canViewPayments
        ? patTreatments
        : patTreatments.map((t) => ({
            ...t,
            packageFeePaisa: 0,
            discountPaisa: 0,
            netPackagePaisa: 0,
          }));

      return {
        patient,
        sourceLead: canViewSeminars ? sourceLead : null,
        doctors,
        doctorsCatalog,
        treatments: safeTreatments,
        sessions: patSessions,
        serviceEnrollments: safeServiceBalances,
        serviceBalances: safeServiceBalances,
        detoxEnrollments: safeServiceBalances.filter((se) => se.serviceType === 'DETOX'),
        detoxSessions: patDetoxSessions,
        dietCards,
        dietDailyLogs: patDietLogs,
        appointments: patAppointments,
        consultations: safeConsultations,
        consultationEntitlement,
        payments: canViewPayments ? patPayments : [],
        installments: canViewPayments ? patInstallments : [],
        refunds: canViewPayments ? patRefunds : [],
        financialSummary: canViewPayments
          ? {
              netPackageTotalPaisa,
              consultationFeesTotalPaisa,
              verifiedPaymentsTotalPaisa,
              pendingPaymentsTotalPaisa,
              verifiedRefundsTotalPaisa,
              remainingBalancePaisa,
            }
          : null,
        activityHistory: canViewAudit ? activityHistory : [],
      };
    });

    if (!profile) {
      res.status(404).json({ error: 'Patient not found.' });
      return;
    }
    res.json(profile);
  } catch (err) {
    console.error('Patient profile error:', err);
    res.status(500).json({ error: 'Unable to load patient profile.' });
  }
});

router.post('/', requireAuth, requirePermission('patients.create', 'Patients'), async (req: AuthenticatedRequest, res) => {
  const parsed = patientCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid patient data' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const patient = await repo.withTransaction(async (tx) => {
      const normalizedPhone = normalizeBdPhone(parsed.data.phone);
      await tx.acquirePatientPhoneLock(normalizedPhone);
      const existing = await tx.listPatients();
      const dup = existing.find((p) => normalizeBdPhone(p.phone) === normalizedPhone);
      if (dup) {
        throw new ConflictError(
          `A patient (${dup.fullName}, ${dup.patientCode}) already exists with phone ${normalizedPhone}.`,
        );
      }

      const settings = await tx.getSettings();
      const reqDocId = parsed.data.assignedDoctorId ?? null;
      const docRecord = reqDocId
        ? ((await tx.findDoctorById(reqDocId)) ?? (await tx.findDoctorByLegacyStaffId(reqDocId)))
        : null;
      const staffDoctor = reqDocId
        ? await tx.findStaffById(docRecord?.legacyStaffId ?? docRecord?.staffProfileId ?? reqDocId)
        : null;
      const now = new Date().toISOString();

      const patSeq = nextSequenceFromCodes(
        existing.map((p) => p.patientCode),
        1001,
      );

      const nextPatient = {
        id: `pat-${crypto.randomUUID().slice(0, 8)}`,
        patientCode: `${settings.patientIdPrefix}-${patSeq}`,
        fullName: parsed.data.fullName,
        phone: normalizedPhone,
        dateOfBirth: parsed.data.dateOfBirth ?? null,
        age: parsed.data.age,
        gender: parsed.data.gender,
        address: parsed.data.address,
        areaThana: parsed.data.areaThana,
        emergencyContact: parsed.data.emergencyContact,
        registrationDate: parsed.data.registrationDate,
        registrationSource: parsed.data.registrationSource,
        referralSource: parsed.data.referralSource,
        assignedDoctorId: staffDoctor?.id ?? docRecord?.legacyStaffId ?? null,
        assignedDoctorRecordId: docRecord?.id ?? null,
        assignedDoctorName: docRecord?.name ?? staffDoctor?.name ?? null,
        firstConsultationDate: null,
        medicalHistory: parsed.data.medicalHistory,
        existingConditions: parsed.data.existingConditions,
        currentMedications: parsed.data.currentMedications,
        allergies: parsed.data.allergies,
        clinicalNotes: parsed.data.clinicalNotes,
        status: parsed.data.status,
        sourceLeadId: null,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertPatient(nextPatient);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'PATIENT_CREATE',
          module: 'Patients',
          recordType: 'Patient',
          recordId: nextPatient.id,
          description: `Registered patient ${nextPatient.fullName} (${nextPatient.patientCode}).`,
          newValues: { patientCode: nextPatient.patientCode, fullName: nextPatient.fullName, phone: nextPatient.phone },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return nextPatient;
    });
    res.status(201).json({ patient });
  } catch (err) {
    res
      .status(err instanceof ConflictError ? 409 : 400)
      .json({ error: err instanceof Error ? err.message : 'Unable to register patient.' });
  }
});

router.patch('/:id', requireAuth, requirePermission('patients.edit', 'Patients'), async (req: AuthenticatedRequest, res) => {
  const parsed = patientCreateSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid patient update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findPatientById(String(req.params.id));
      if (!existing) throw new Error('Patient not found.');

      if (parsed.data.status === 'Archived' && !hasPermission(actor, 'patients.archive')) {
        throw new Error('Forbidden: You do not have permission to archive patient records.');
      }

      let nextPhone = existing.phone;
      if (parsed.data.phone !== undefined) {
        nextPhone = normalizeBdPhone(parsed.data.phone);
        await tx.acquirePatientPhoneLock(nextPhone);
        const allPatients = await tx.listPatients();
        const dup = allPatients.find(
          (p) => p.id !== existing.id && normalizeBdPhone(p.phone) === nextPhone,
        );
        if (dup) {
          throw new ConflictError(
            `Another patient (${dup.fullName}, ${dup.patientCode}) already uses phone ${nextPhone}.`,
          );
        }
      }

      let nextStaffDocId = existing.assignedDoctorId;
      let nextDocRecordId = existing.assignedDoctorRecordId ?? null;
      let nextDocName = existing.assignedDoctorName;
      if (parsed.data.assignedDoctorId !== undefined) {
        if (!parsed.data.assignedDoctorId) {
          nextStaffDocId = null;
          nextDocRecordId = null;
          nextDocName = null;
        } else {
          const reqDocId = parsed.data.assignedDoctorId;
          const docRecord =
            (await tx.findDoctorById(reqDocId)) ??
            (await tx.findDoctorByLegacyStaffId(reqDocId));
          const staffDoctor = await tx.findStaffById(
            docRecord?.legacyStaffId ?? docRecord?.staffProfileId ?? reqDocId,
          );
          nextStaffDocId = staffDoctor?.id ?? docRecord?.legacyStaffId ?? null;
          nextDocRecordId = docRecord?.id ?? null;
          nextDocName = docRecord?.name ?? staffDoctor?.name ?? null;
        }
      }

      const next = {
        ...existing,
        ...parsed.data,
        phone: nextPhone,
        assignedDoctorId: nextStaffDocId,
        assignedDoctorRecordId: nextDocRecordId,
        assignedDoctorName: nextDocName,
        updatedAt: new Date().toISOString(),
      };

      await tx.updatePatient(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: parsed.data.status === 'Archived' ? 'PATIENT_ARCHIVE' : 'PATIENT_UPDATE',
          module: 'Patients',
          recordType: 'Patient',
          recordId: existing.id,
          description: `Updated patient record ${existing.patientCode} (${next.fullName}).`,
          previousValues: {
            status: existing.status,
            phone: existing.phone,
            assignedDoctorId: existing.assignedDoctorId,
            clinicalNotes: existing.clinicalNotes,
          },
          newValues: {
            status: next.status,
            phone: next.phone,
            assignedDoctorId: next.assignedDoctorId,
            clinicalNotes: next.clinicalNotes,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ patient: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to update patient.';
    const status =
      err instanceof ConflictError
        ? 409
        : msg.startsWith('Forbidden')
          ? 403
          : msg === 'Patient not found.'
            ? 404
            : 400;
    res.status(status).json({ error: msg });
  }
});

export default router;
