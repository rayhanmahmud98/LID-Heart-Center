import { Router } from 'express';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import {
  calculateNetOperatingCashPaisa,
  calculateRemainingBalancePaisa,
} from '../../shared/money.ts';

const router = Router();

router.get('/', requireAuth, requirePermission('dashboard.view', 'Dashboard'), async (_req, res) => {
  try {
    const repo = getRepository();
    const today = getDhakaTodayIso(0);
    const currentMonth = today.slice(0, 7);

    const payload = await repo.withTransaction(async (tx) => {
      const [
        patients,
        treatments,
        sessions,
        appointments,
        payments,
        installments,
        refunds,
        expenses,
        registrations,
        machines,
      ] = await Promise.all([
        tx.listPatients(),
        tx.listTreatments(),
        tx.listSessions(),
        tx.listAppointments(),
        tx.listPayments(),
        tx.listInstallments(),
        tx.listRefunds(),
        tx.listExpenses(),
        tx.listSeminarRegistrations(),
        tx.listMachines(),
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

      const monthlyPackageSalesPaisa = treatments
        .filter((t) => t.startDate.startsWith(currentMonth))
        .reduce((acc, t) => acc + t.netPackagePaisa, 0);

      const monthlyExpensesPaisa = expenses
        .filter((e) => e.status === 'Approved' && e.expenseDate.startsWith(currentMonth))
        .reduce((acc, e) => acc + e.amountPaisa, 0);

      const netOperatingCashPaisa = calculateNetOperatingCashPaisa({
        verifiedCollectionsPaisa: monthlyVerifiedCollectionsPaisa,
        verifiedRefundsPaisa: monthlyVerifiedRefundsPaisa,
        approvedExpensesPaisa: monthlyExpensesPaisa,
      });

      // Pending Dues across active/non-discontinued treatments
      let pendingDuesPaisa = 0;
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

      const patientMap = new Map(patients.map((p) => [p.id, p]));
      const overdueInstallments = installments
        .filter((i) => i.status === 'Overdue' || (i.status === 'Pending' && i.dueDate < today))
        .map((i) => ({
          ...i,
          patientName: patientMap.get(i.patientId)?.fullName ?? 'Unknown',
          patientCode: patientMap.get(i.patientId)?.patientCode ?? '',
        }))
        .slice(0, 6);

      // Build revenue vs expense chart over the last 30 days grouped by 5-day buckets or dates with activity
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

      // Treatment progress distribution
      const progressDistribution = [
        { stage: '0/35 Planned', count: treatments.filter((t) => t.completedSessionsCount === 0).length },
        { stage: '1–10 Sessions', count: treatments.filter((t) => t.completedSessionsCount >= 1 && t.completedSessionsCount <= 10).length },
        { stage: '11–20 Sessions', count: treatments.filter((t) => t.completedSessionsCount >= 11 && t.completedSessionsCount <= 20).length },
        { stage: '21–34 Sessions', count: treatments.filter((t) => t.completedSessionsCount >= 21 && t.completedSessionsCount <= 34).length },
        { stage: '35/35 Completed', count: treatments.filter((t) => t.completedSessionsCount === 35).length },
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
        kpis: {
          totalPatients,
          activePatients,
          treatmentCompleted: treatmentCompletedCount,
          todaysAppointments: todaysAppointmentsList.length,
          todaysEecpSessions: todaysSessions.length,
          todaysVerifiedCollectionsPaisa,
          monthlyVerifiedCollectionsPaisa,
          monthlyPackageSalesPaisa,
          pendingDuesPaisa,
          monthlyExpensesPaisa,
          netOperatingCashPaisa,
          seminarRegistrations: seminarRegistrationsCount,
          convertedLeads: convertedLeadsCount,
          seminarConversionRate,
        },
        widgets: {
          todaysSchedule: todaysAppointmentsList,
          upcomingAppointments: upcomingAppointmentsList,
          recentPatients: patients.slice(0, 5),
          recentSeminarLeads: registrations.slice(0, 5),
          followUpReminders,
          pendingVerificationPayments: pendingVerificationPayments.slice(0, 6),
          overdueInstallments,
          recentPayments: payments.slice(0, 6),
          recentExpenses: expenses.slice(0, 5),
          machines,
        },
        charts: {
          revenueVsExpense: Array.from(dateBuckets.values()),
          treatmentProgress: progressDistribution,
          leadPipeline,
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
