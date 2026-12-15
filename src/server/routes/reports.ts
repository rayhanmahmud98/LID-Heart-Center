import { Router } from 'express';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import {
  calculateNetOperatingCashPaisa,
  calculateRemainingBalancePaisa,
} from '../../shared/money.ts';
import type { AppointmentServiceType, ServiceEnrollment } from '../../shared/types.ts';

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

router.get('/', requireAuth, requirePermission('reports.view', 'Reports'), async (req, res) => {
  try {
    const today = getDhakaTodayIso(0);
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const fromDate = String(req.query.from ?? defaultFrom);
    const toDate = String(req.query.to ?? today);
    const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!isoDateRegex.test(fromDate) || !isoDateRegex.test(toDate)) {
      res.status(400).json({ error: 'Invalid report date format. Use YYYY-MM-DD.' });
      return;
    }
    if (fromDate > toDate) {
      res.status(400).json({ error: 'Report start date cannot be after end date.' });
      return;
    }

    const inRange = (d: string | null | undefined) => {
      if (!d) return false;
      const day = d.slice(0, 10);
      return day >= fromDate && day <= toDate;
    };

    const repo = getRepository();
    const report = await repo.withTransaction(async (tx) => {
      const [
        settings,
        patients,
        treatments,
        sessions,
        serviceEnrollments,
        detoxSessions,
        dietCards,
        appointments,
        payments,
        refunds,
        expenses,
        registrations,
      ] = await Promise.all([
        tx.getSettings(),
        tx.listPatients(),
        tx.listTreatments(),
        tx.listSessions(),
        tx.listServiceEnrollments(),
        tx.listDetoxSessions(),
        tx.listDietCards(),
        tx.listAppointments(),
        tx.listPayments(),
        tx.listRefunds(),
        tx.listExpenses(),
        tx.listSeminarRegistrations(),
      ]);

      const rangeTreatments = treatments.filter((t) => inRange(t.startDate));
      const rangeEnrollments = serviceEnrollments.filter((se) => inRange(se.startDate));
      const rangeConsultations = appointments.filter(
        (a) =>
          a.appointmentType === 'Doctor Consultation' &&
          a.status !== 'Cancelled' &&
          a.status !== 'No Show' &&
          inRange(a.appointmentDate),
      );
      const rangePayments = payments.filter((p) => inRange(p.paymentDatetime));
      const rangeRefunds = refunds.filter((r) => inRange(r.refundDate));
      const rangeExpenses = expenses.filter((e) => inRange(e.expenseDate));

      const packageRevenuePaisa =
        (serviceEnrollments.length > 0
          ? rangeEnrollments.reduce((acc, se) => acc + se.netPackagePaisa, 0)
          : rangeTreatments.reduce((acc, t) => acc + t.netPackagePaisa, 0)) +
        rangeConsultations.reduce((acc, c) => acc + (c.consultationFeePaisa ?? 0), 0);

      const verifiedCollectionsPaisa = rangePayments
        .filter((p) => p.verificationStatus === 'Verified')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const pendingVerificationPaisa = rangePayments
        .filter((p) => p.verificationStatus === 'Pending Verification')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const rejectedPaymentsPaisa = rangePayments
        .filter((p) => p.verificationStatus === 'Rejected')
        .reduce((acc, p) => acc + p.amountPaisa, 0);
      const verifiedRefundsPaisa = rangeRefunds
        .filter((r) => r.verificationStatus === 'Verified')
        .reduce((acc, r) => acc + r.amountPaisa, 0);
      const approvedExpensesPaisa = rangeExpenses
        .filter((e) => e.status === 'Approved')
        .reduce((acc, e) => acc + e.amountPaisa, 0);

      const netOperatingCashPaisa = calculateNetOperatingCashPaisa({
        verifiedCollectionsPaisa,
        verifiedRefundsPaisa,
        approvedExpensesPaisa,
      });

      // Overall clinic remaining patient dues across all services + renewal consultations
      let remainingPatientDuesPaisa = 0;
      const enrollmentRows = serviceEnrollments;
      if (enrollmentRows.length > 0) {
        for (const se of enrollmentRows) {
          if (se.status === 'Discontinued') continue;
          const paid = payments
            .filter((p) => matchesEnrollmentPayment(se, p) && p.verificationStatus === 'Verified')
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const ref = refunds
            .filter((r) => matchesEnrollmentPayment(se, r) && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          const rem = calculateRemainingBalancePaisa({
            netPackagePaisa: se.netPackagePaisa,
            verifiedPaymentsPaisa: paid,
            verifiedRefundsPaisa: ref,
          });
          if (rem > 0) remainingPatientDuesPaisa += rem;
        }
      } else {
        for (const t of treatments) {
          if (t.status === 'Discontinued') continue;
          const paid = payments
            .filter((p) => p.treatmentId === t.id && p.verificationStatus === 'Verified')
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const ref = refunds
            .filter((r) => r.treatmentId === t.id && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          const rem = calculateRemainingBalancePaisa({
            netPackagePaisa: t.netPackagePaisa,
            verifiedPaymentsPaisa: paid,
            verifiedRefundsPaisa: ref,
          });
          if (rem > 0) remainingPatientDuesPaisa += rem;
        }
      }

      const allActiveConsultations = appointments.filter(
        (a) =>
          a.appointmentType === 'Doctor Consultation' &&
          a.status !== 'Cancelled' &&
          a.status !== 'No Show',
      );
      for (const c of allActiveConsultations) {
        if ((c.consultationFeePaisa ?? 0) <= 0) continue;
        const paid = payments
          .filter((p) => p.appointmentId === c.id && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const ref = refunds
          .filter((r) => r.appointmentId === c.id && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);
        const rem = calculateRemainingBalancePaisa({
          netPackagePaisa: c.consultationFeePaisa ?? 0,
          verifiedPaymentsPaisa: paid,
          verifiedRefundsPaisa: ref,
        });
        if (rem > 0) remainingPatientDuesPaisa += rem;
      }

      // Per-service breakdown in period + cumulative outstanding dues
      const serviceTypes: AppointmentServiceType[] = ['EECP', 'DETOX', 'DIET_CARD', 'CONSULTATION'];
      const serviceBreakdown = serviceTypes.map((svc) => {
        if (svc === 'CONSULTATION') {
          const billedPaisa = rangeConsultations.reduce(
            (acc, c) => acc + (c.consultationFeePaisa ?? 0),
            0,
          );
          const collectedPaisa = rangePayments
            .filter((p) => (p.serviceType ?? 'EECP') === 'CONSULTATION' && p.verificationStatus === 'Verified')
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const refundedPaisa = rangeRefunds
            .filter((r) => (r.serviceType ?? 'EECP') === 'CONSULTATION' && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          let outstandingDuesPaisa = 0;
          for (const c of allActiveConsultations) {
            if ((c.consultationFeePaisa ?? 0) <= 0) continue;
            const pSum = payments
              .filter((p) => p.appointmentId === c.id && p.verificationStatus === 'Verified')
              .reduce((acc, p) => acc + p.amountPaisa, 0);
            const rSum = refunds
              .filter((r) => r.appointmentId === c.id && r.verificationStatus === 'Verified')
              .reduce((acc, r) => acc + r.amountPaisa, 0);
            const rem = calculateRemainingBalancePaisa({
              netPackagePaisa: c.consultationFeePaisa ?? 0,
              verifiedPaymentsPaisa: pSum,
              verifiedRefundsPaisa: rSum,
            });
            if (rem > 0) outstandingDuesPaisa += rem;
          }
          return {
            serviceType: svc,
            count: rangeConsultations.length,
            billedPaisa,
            verifiedCollectionsPaisa: collectedPaisa,
            verifiedRefundsPaisa: refundedPaisa,
            outstandingDuesPaisa,
          };
        }

        const svcRangeEnrollments = rangeEnrollments.filter((se) => se.serviceType === svc);
        const svcAllEnrollments = enrollmentRows.filter((se) => se.serviceType === svc);
        const billedPaisa = svcRangeEnrollments.reduce((acc, se) => acc + se.netPackagePaisa, 0);
        const collectedPaisa = rangePayments
          .filter((p) => (p.serviceType ?? 'EECP') === svc && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0);
        const refundedPaisa = rangeRefunds
          .filter((r) => (r.serviceType ?? 'EECP') === svc && r.verificationStatus === 'Verified')
          .reduce((acc, r) => acc + r.amountPaisa, 0);

        let outstandingDuesPaisa = 0;
        for (const se of svcAllEnrollments) {
          if (se.status === 'Discontinued') continue;
          const pSum = payments
            .filter((p) => matchesEnrollmentPayment(se, p) && p.verificationStatus === 'Verified')
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const rSum = refunds
            .filter((r) => matchesEnrollmentPayment(se, r) && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          const rem = calculateRemainingBalancePaisa({
            netPackagePaisa: se.netPackagePaisa,
            verifiedPaymentsPaisa: pSum,
            verifiedRefundsPaisa: rSum,
          });
          if (rem > 0) outstandingDuesPaisa += rem;
        }

        return {
          serviceType: svc,
          count: svcRangeEnrollments.length,
          billedPaisa,
          verifiedCollectionsPaisa: collectedPaisa,
          verifiedRefundsPaisa: refundedPaisa,
          outstandingDuesPaisa,
        };
      });

      const consultationMetrics = {
        totalConsultations: rangeConsultations.length,
        freeFirstMonthCount: rangeConsultations.filter(
          (c) => c.feePolicyApplied === 'Free First Month' && !c.feeWaived,
        ).length,
        renewalPaidCount: rangeConsultations.filter(
          (c) => (c.consultationFeePaisa ?? 0) > 0,
        ).length,
        waivedCount: rangeConsultations.filter((c) => Boolean(c.feeWaived)).length,
        totalConsultationFeeBilledPaisa: rangeConsultations.reduce(
          (acc, c) => acc + (c.consultationFeePaisa ?? 0),
          0,
        ),
        totalConsultationCollectedPaisa: rangePayments
          .filter((p) => (p.serviceType ?? 'EECP') === 'CONSULTATION' && p.verificationStatus === 'Verified')
          .reduce((acc, p) => acc + p.amountPaisa, 0),
      };

      const newPatients = patients.filter((p) => inRange(p.registrationDate)).length;
      const activePatients = patients.filter((p) => p.status === 'Active').length;
      const completedTreatments = treatments.filter(
        (t) => t.status === 'Completed' && (!t.completedAt || inRange(t.completedAt)),
      ).length;
      const completedSessions = sessions.filter(
        (s) => s.status === 'Completed' && inRange(s.sessionDate),
      ).length;
      const completedDetoxSessions = detoxSessions.filter(
        (ds) => ds.status === 'Completed' && inRange(ds.sessionDate),
      ).length;
      const activeDietCards = dietCards.filter((dc) => dc.status === 'Active').length;
      const seminarRegsInPeriod = registrations.filter((r) => inRange(r.createdAt)).length;
      const seminarConversionsInPeriod = registrations.filter(
        (r) => r.leadStatus === 'Converted to Patient' && inRange(r.convertedAt ?? r.createdAt),
      ).length;

      // Dynamic expense category breakdown
      const expCatMap = new Map<string, number>();
      for (const e of rangeExpenses.filter((x) => x.status === 'Approved')) {
        expCatMap.set(e.category, (expCatMap.get(e.category) ?? 0) + Math.round(e.amountPaisa / 100));
      }

      // Payment method breakdown (Verified)
      const methodMap = new Map<string, number>();
      for (const p of rangePayments.filter((x) => x.verificationStatus === 'Verified')) {
        methodMap.set(
          p.paymentMethod,
          (methodMap.get(p.paymentMethod) ?? 0) + Math.round(p.amountPaisa / 100),
        );
      }

      // Daily income vs expense series in range
      const dailyMap = new Map<string, { date: string; collectionsBdt: number; expensesBdt: number }>();
      for (const p of rangePayments.filter((x) => x.verificationStatus === 'Verified')) {
        const d = p.paymentDatetime.slice(0, 10);
        const row = dailyMap.get(d) ?? { date: d, collectionsBdt: 0, expensesBdt: 0 };
        row.collectionsBdt += Math.round(p.amountPaisa / 100);
        dailyMap.set(d, row);
      }
      for (const e of rangeExpenses.filter((x) => x.status === 'Approved')) {
        const d = e.expenseDate.slice(0, 10);
        const row = dailyMap.get(d) ?? { date: d, collectionsBdt: 0, expensesBdt: 0 };
        row.expensesBdt += Math.round(e.amountPaisa / 100);
        dailyMap.set(d, row);
      }

      return {
        accountingBasis: 'Operational Cash-Basis Report',
        clinicName: settings.clinicName,
        clinicAddress: settings.address,
        period: { fromDate, toDate },
        financialKpis: {
          packageRevenuePaisa,
          verifiedCollectionsPaisa,
          pendingVerificationPaisa,
          rejectedPaymentsPaisa,
          verifiedRefundsPaisa,
          remainingPatientDuesPaisa,
          approvedExpensesPaisa,
          netOperatingCashPaisa,
        },
        serviceBreakdown,
        consultationMetrics,
        operationalKpis: {
          newPatients,
          activePatients,
          completedTreatments,
          completedSessions,
          completedDetoxSessions,
          activeDietCards,
          consultationAppointments: rangeConsultations.length,
          seminarRegistrations: seminarRegsInPeriod,
          seminarConversions: seminarConversionsInPeriod,
        },
        charts: {
          incomeVsExpense: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
          expenseCategories: Array.from(expCatMap.entries()).map(([name, amountBdt]) => ({
            name,
            amountBdt,
          })),
          collectionsByMethod: Array.from(methodMap.entries()).map(([method, amountBdt]) => ({
            method,
            amountBdt,
          })),
        },
      };
    });

    res.json(report);
  } catch (err) {
    console.error('Report error:', err);
    res.status(500).json({ error: 'Unable to generate financial report.' });
  }
});

export default router;
