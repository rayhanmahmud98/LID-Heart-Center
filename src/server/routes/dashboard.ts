import { Router } from 'express';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import { requireAuth, requirePermission, type AuthenticatedRequest } from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import {
  calculateNetOperatingCashPaisa,
  calculateRemainingBalancePaisa,
} from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import { evaluatePaymentDeadline } from '../../shared/serviceRules.ts';

const router = Router();

router.get('/', requireAuth, requirePermission('dashboard.view', 'Dashboard'), async (req: AuthenticatedRequest, res) => {
  try {
    const repo = getRepository();
    const actor = req.authUser!;
    const canViewPayments = hasPermission(actor, 'payments.view');
    const canViewExpenses = hasPermission(actor, 'expenses.view');
    const canViewSeminars = hasPermission(actor, 'seminars.view');
    const today = getDhakaTodayIso(0);
    const currentMonth = today.slice(0, 7);

    const payload = await repo.withTransaction(async (tx) => {
      const [
        patients,
        treatments,
        sessions,
        serviceEnrollments,
        detoxSessions,
        dietCards,
        appointments,
        payments,
        installments,
        refunds,
        expenses,
        registrations,
        machines,
        settings,
      ] = await Promise.all([
        tx.listPatients(),
        tx.listTreatments(),
        tx.listSessions(),
        tx.listServiceEnrollments(),
        tx.listDetoxSessions(),
        tx.listDietCards(),
        tx.listAppointments(),
        tx.listPayments(),
        tx.listInstallments(),
        tx.listRefunds(),
        tx.listExpenses(),
        tx.listSeminarRegistrations(),
        tx.listMachines(),
        tx.getSettings(),
      ]);

      const totalPatients = patients.filter((p) => p.status !== 'Archived').length;
      const activePatients = patients.filter((p) => p.status === 'Active').length;
      const treatmentCompletedCount = treatments.filter((t) => t.status === 'Completed').length;

      const todaysAppointmentsList = appointments.filter(
        (a) => a.appointmentDate === today && a.status !== 'Cancelled',
      );
      const upcomingAppointmentsList = appointments
        .filter((a) => a.appointmentDate >= today && ['Scheduled', 'Confirmed', 'In Progress'].includes(a.status))
        .sort((a, b) => `${a.appointmentDate} ${a.startTime}`.localeCompare(`${b.appointmentDate} ${b.startTime}`))
        .slice(0, 6);

      const todaysSessions = sessions.filter((s) => s.sessionDate === today);
      const todaysDetoxSessions = detoxSessions.filter((ds) => ds.sessionDate === today);

      const verifiedPayments = payments.filter((p) => p.verificationStatus === 'Verified');
      const pendingVerificationPayments = payments.filter(
        (p) => p.verificationStatus === 'Pending Verification',
      );

      const todaysVerifiedCollectionsPaisa = verifiedPayments
        .filter((p) => p.paymentDatetime.startsWith(today))
        .reduce((acc, p) => acc + p.amountPaisa, 0);

      const monthlyVerifiedCollectionsPaisa = verifiedPayments
        .filter((p) => p.paymentDatetime.startsWith(currentMonth))
        .reduce((acc, p) => acc + p.amountPaisa, 0);

      const monthlyVerifiedRefundsPaisa = refunds
        .filter((r) => r.verificationStatus === 'Verified' && r.refundDate.startsWith(currentMonth))
        .reduce((acc, r) => acc + r.amountPaisa, 0);

      const monthlyPackageSalesPaisa =
        (serviceEnrollments.length > 0
          ? serviceEnrollments
              .filter((se) => se.startDate.startsWith(currentMonth))
              .reduce((acc, se) => acc + se.netPackagePaisa, 0)
          : treatments
              .filter((t) => t.startDate.startsWith(currentMonth))
              .reduce((acc, t) => acc + t.netPackagePaisa, 0)) +
        appointments
          .filter(
            (a) =>
              a.appointmentType === 'Doctor Consultation' &&
              a.status !== 'Cancelled' &&
              a.status !== 'No Show' &&
              a.appointmentDate.startsWith(currentMonth),
          )
          .reduce((acc, a) => acc + (a.consultationFeePaisa ?? 0), 0);

      const monthlyExpensesPaisa = expenses
        .filter((e) => e.status === 'Approved' && e.expenseDate.startsWith(currentMonth))
        .reduce((acc, e) => acc + e.amountPaisa, 0);

      const netOperatingCashPaisa = calculateNetOperatingCashPaisa({
        verifiedCollectionsPaisa: monthlyVerifiedCollectionsPaisa,
        verifiedRefundsPaisa: monthlyVerifiedRefundsPaisa,
        approvedExpensesPaisa: monthlyExpensesPaisa,
      });

      const patientMap = new Map(patients.map((p) => [p.id, p]));

      // Pending Dues across active/non-discontinued service enrollments + unpaid consultations
      let pendingDuesPaisa = 0;
      const overduePaymentDeadlines: Array<Record<string, unknown>> = [];

      const enrollmentListForDues = serviceEnrollments.length > 0 ? serviceEnrollments : [];
      if (enrollmentListForDues.length > 0) {
        for (const se of enrollmentListForDues) {
          if (se.status === 'Discontinued') continue;
          const sePaid = verifiedPayments
            .filter(
              (p) =>
                p.serviceEnrollmentId === se.id ||
                (se.legacyTreatmentId && p.treatmentId === se.legacyTreatmentId),
            )
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const seRefunds = refunds
            .filter(
              (r) =>
                r.verificationStatus === 'Verified' &&
                (r.serviceEnrollmentId === se.id ||
                  (se.legacyTreatmentId && r.treatmentId === se.legacyTreatmentId)),
            )
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          const bal = calculateRemainingBalancePaisa({
            netPackagePaisa: se.netPackagePaisa,
            verifiedPaymentsPaisa: sePaid,
            verifiedRefundsPaisa: seRefunds,
          });
          if (bal > 0) pendingDuesPaisa += bal;

          const dl = evaluatePaymentDeadline({
            netPackagePaisa: se.netPackagePaisa,
            verifiedPaymentsPaisa: sePaid,
            verifiedRefundsPaisa: seRefunds,
            startDate: se.startDate,
            paymentDeadlineDate: se.paymentDeadlineDate,
            originalPaymentDeadlineDate: se.originalPaymentDeadlineDate,
            asOfDate: today,
            deadlineDays: settings.paymentDeadlineDays ?? 45,
          });
          if (dl.isOverdue) {
            overduePaymentDeadlines.push({
              enrollmentId: se.id,
              enrollmentCode: se.enrollmentCode,
              serviceType: se.serviceType,
              patientId: se.patientId,
              patientName: patientMap.get(se.patientId)?.fullName ?? 'Unknown',
              patientCode: patientMap.get(se.patientId)?.patientCode ?? '',
              deadlineDate: dl.deadlineDate,
              daysOverdue: Math.abs(dl.daysRemaining),
              remainingBalancePaisa: dl.remainingBalancePaisa,
            });
          }
        }
      } else {
        for (const trt of treatments) {
          if (trt.status === 'Discontinued') continue;
          const trtPaid = verifiedPayments
            .filter((p) => p.treatmentId === trt.id)
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const trtRefunds = refunds
            .filter((r) => r.treatmentId === trt.id && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          const bal = calculateRemainingBalancePaisa({
            netPackagePaisa: trt.netPackagePaisa,
            verifiedPaymentsPaisa: trtPaid,
            verifiedRefundsPaisa: trtRefunds,
          });
          if (bal > 0) pendingDuesPaisa += bal;
        }
      }

      for (const apt of appointments) {
        if (
          apt.appointmentType === 'Doctor Consultation' &&
          apt.status !== 'Cancelled' &&
          apt.status !== 'No Show' &&
          (apt.consultationFeePaisa ?? 0) > 0
        ) {
          const aptPaid = verifiedPayments
            .filter((p) => p.appointmentId === apt.id)
            .reduce((acc, p) => acc + p.amountPaisa, 0);
          const aptRefunds = refunds
            .filter((r) => r.appointmentId === apt.id && r.verificationStatus === 'Verified')
            .reduce((acc, r) => acc + r.amountPaisa, 0);
          const bal = calculateRemainingBalancePaisa({
            netPackagePaisa: apt.consultationFeePaisa ?? 0,
            verifiedPaymentsPaisa: aptPaid,
            verifiedRefundsPaisa: aptRefunds,
          });
          if (bal > 0) pendingDuesPaisa += bal;
        }
      }

      const consultations = appointments.filter((a) => a.appointmentType === 'Doctor Consultation');
      const freeConsultationsCount = consultations.filter(
        (c) => c.feePolicyApplied === 'Free First Month' || c.feeWaived,
      ).length;
      const paidConsultationsCount = consultations.filter(
        (c) => (c.consultationFeePaisa ?? 0) > 0 && c.status !== 'Cancelled' && c.status !== 'No Show',
      ).length;
      const consultationRevenuePaisa = verifiedPayments
        .filter((p) => p.serviceType === 'CONSULTATION')
        .reduce((acc, p) => acc + p.amountPaisa, 0);

      const serviceEnrollmentsByType = {
        EECP: serviceEnrollments.filter((se) => se.serviceType === 'EECP' && se.status !== 'Discontinued').length,
        DETOX: serviceEnrollments.filter((se) => se.serviceType === 'DETOX' && se.status !== 'Discontinued').length,
        DIET_CARD: serviceEnrollments.filter((se) => se.serviceType === 'DIET_CARD' && se.status !== 'Discontinued').length,
      };

      const dietCardsDueReview = dietCards
        .filter((dc) => dc.status === 'Active' && dc.reviewDate && dc.reviewDate <= today)
        .slice(0, 6)
        .map((dc) => ({
          ...dc,
          patientName: patientMap.get(dc.patientId)?.fullName ?? 'Unknown',
          patientCode: patientMap.get(dc.patientId)?.patientCode ?? '',
        }));

      const seminarRegistrationsCount = registrations.length;
      const convertedLeadsCount = registrations.filter(
        (r) => r.leadStatus === 'Converted to Patient',
      ).length;
      const seminarConversionRate =
        seminarRegistrationsCount > 0
          ? Math.round((convertedLeadsCount / seminarRegistrationsCount) * 1000) / 10
          : 0;

      const followUpReminders = registrations
        .filter(
          (r) =>
            r.followUpDate &&
            r.leadStatus !== 'Converted to Patient' &&
            r.leadStatus !== 'Not Interested',
        )
        .sort((a, b) => (a.followUpDate ?? '').localeCompare(b.followUpDate ?? ''))
        .slice(0, 6);

      const overdueInstallments = installments
        .filter((i) => i.status === 'Overdue' || (i.status === 'Pending' && i.dueDate < today))
        .map((i) => ({
          ...i,
          patientName: patientMap.get(i.patientId)?.fullName ?? 'Unknown',
          patientCode: patientMap.get(i.patientId)?.patientCode ?? '',
        }))
        .slice(0, 6);

      // Build revenue vs expense chart over the last 15 days
      const dateBuckets = new Map<string, { date: string; collectionsBdt: number; expensesBdt: number }>();
      for (let d = -14; d <= 0; d++) {
        const dt = getDhakaTodayIso(d);
        dateBuckets.set(dt, { date: dt.slice(5), collectionsBdt: 0, expensesBdt: 0 });
      }
      for (const p of verifiedPayments) {
        const dt = p.paymentDatetime.slice(0, 10);
        const bucket = dateBuckets.get(dt);
        if (bucket) bucket.collectionsBdt += Math.round(p.amountPaisa / 100);
      }
      for (const e of expenses.filter((x) => x.status === 'Approved')) {
        const bucket = dateBuckets.get(e.expenseDate);
        if (bucket) bucket.expensesBdt += Math.round(e.amountPaisa / 100);
      }

      // Treatment progress distribution (mutually exclusive across 36-session and legacy 35-session packages)
      const isTrtDone = (t: (typeof treatments)[number]) =>
        t.status === 'Completed' || t.completedSessionsCount >= (t.totalSessionsTarget || 36);
      const progressDistribution = [
        {
          stage: '0 Planned',
          count: treatments.filter((t) => !isTrtDone(t) && t.completedSessionsCount === 0).length,
        },
        {
          stage: '1–10 Sessions',
          count: treatments.filter(
            (t) => !isTrtDone(t) && t.completedSessionsCount >= 1 && t.completedSessionsCount <= 10,
          ).length,
        },
        {
          stage: '11–20 Sessions',
          count: treatments.filter(
            (t) => !isTrtDone(t) && t.completedSessionsCount >= 11 && t.completedSessionsCount <= 20,
          ).length,
        },
        {
          stage: '21–35 Sessions',
          count: treatments.filter((t) => !isTrtDone(t) && t.completedSessionsCount >= 21).length,
        },
        { stage: 'Completed', count: treatments.filter(isTrtDone).length },
      ];

      // Seminar lead pipeline breakdown
      const leadPipeline = [
        'New Lead',
        'Contacted',
        'Follow-up Required',
        'Consultation Booked',
        'Converted to Patient',
        'Not Interested',
      ].map((status) => ({
        status,
        count: registrations.filter((r) => r.leadStatus === status).length,
      }));

      // Patient registration trend by registrationDate
      const regTrendMap = new Map<string, number>();
      for (const p of patients) {
        regTrendMap.set(p.registrationDate, (regTrendMap.get(p.registrationDate) ?? 0) + 1);
      }
      const registrationTrend = Array.from(regTrendMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-10)
        .map(([date, count]) => ({ date: date.slice(5), count }));

      return {
        today,
        access: {
          canViewPayments,
          canViewExpenses,
          canViewSeminars,
        },
        kpis: {
          totalPatients,
          activePatients,
          treatmentCompleted: treatmentCompletedCount,
          todaysAppointments: todaysAppointmentsList.length,
          todaysEecpSessions: todaysSessions.length,
          todaysDetoxSessions: todaysDetoxSessions.length,
          todaysVerifiedCollectionsPaisa: canViewPayments ? todaysVerifiedCollectionsPaisa : null,
          monthlyVerifiedCollectionsPaisa: canViewPayments ? monthlyVerifiedCollectionsPaisa : null,
          monthlyPackageSalesPaisa: canViewPayments ? monthlyPackageSalesPaisa : null,
          pendingDuesPaisa: canViewPayments ? pendingDuesPaisa : null,
          monthlyExpensesPaisa: canViewExpenses ? monthlyExpensesPaisa : null,
          netOperatingCashPaisa:
            canViewPayments && canViewExpenses ? netOperatingCashPaisa : null,
          seminarRegistrations: canViewSeminars ? seminarRegistrationsCount : null,
          convertedLeads: canViewSeminars ? convertedLeadsCount : null,
          seminarConversionRate: canViewSeminars ? seminarConversionRate : null,
          serviceEnrollmentsByType,
          activeDetoxCount: serviceEnrollments.filter((se) => se.serviceType === 'DETOX' && se.status === 'Active').length,
          activeDietCardsCount: dietCards.filter((dc) => dc.status === 'Active').length,
          consultationRevenuePaisa: canViewPayments ? consultationRevenuePaisa : null,
          freeConsultationsCount,
          paidConsultationsCount,
        },
        widgets: {
          todaysSchedule: todaysAppointmentsList,
          upcomingAppointments: upcomingAppointmentsList,
          recentPatients: patients.slice(0, 5),
          recentSeminarLeads: canViewSeminars ? registrations.slice(0, 5) : [],
          followUpReminders: canViewSeminars ? followUpReminders : [],
          pendingVerificationPayments: canViewPayments ? pendingVerificationPayments.slice(0, 6) : [],
          overdueInstallments: canViewPayments ? overdueInstallments : [],
          overduePaymentDeadlines: canViewPayments ? overduePaymentDeadlines.slice(0, 8) : [],
          dietCardsDueReview,
          recentPayments: canViewPayments ? payments.slice(0, 6) : [],
          recentExpenses: canViewExpenses ? expenses.slice(0, 5) : [],
          machines,
        },
        charts: {
          revenueVsExpense:
            canViewPayments || canViewExpenses
              ? Array.from(dateBuckets.values()).map((b) => ({
                  date: b.date,
                  collectionsBdt: canViewPayments ? b.collectionsBdt : 0,
                  expensesBdt: canViewExpenses ? b.expensesBdt : 0,
                }))
              : [],
          treatmentProgress: progressDistribution,
          leadPipeline: canViewSeminars ? leadPipeline : [],
          registrationTrend,
        },
      };
    });

    res.json(payload);
  } catch (err) {
    console.error('Dashboard error:', err);
    res.status(500).json({ error: 'Unable to compute clinic dashboard metrics.' });
  }
});

export default router;
