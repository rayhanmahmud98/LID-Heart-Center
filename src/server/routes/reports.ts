import { Router } from 'express';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import {
  calculateNetOperatingCashPaisa,
  calculateRemainingBalancePaisa,
} from '../../shared/money.ts';

const router = Router();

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
      const [settings, patients, treatments, sessions, payments, refunds, expenses, registrations] =
        await Promise.all([
          tx.getSettings(),
          tx.listPatients(),
          tx.listTreatments(),
          tx.listSessions(),
          tx.listPayments(),
          tx.listRefunds(),
          tx.listExpenses(),
          tx.listSeminarRegistrations(),
        ]);

      const rangeTreatments = treatments.filter((t) => inRange(t.startDate));
      const rangePayments = payments.filter((p) => inRange(p.paymentDatetime));
      const rangeRefunds = refunds.filter((r) => inRange(r.refundDate));
      const rangeExpenses = expenses.filter((e) => inRange(e.expenseDate));

      const packageRevenuePaisa = rangeTreatments.reduce((acc, t) => acc + t.netPackagePaisa, 0);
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

      // Overall clinic remaining patient dues as of report date
      let remainingPatientDuesPaisa = 0;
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

      const newPatients = patients.filter((p) => inRange(p.registrationDate)).length;
      const activePatients = patients.filter((p) => p.status === 'Active').length;
      const completedTreatments = treatments.filter(
        (t) => t.status === 'Completed' && (!t.completedAt || inRange(t.completedAt)),
      ).length;
      const completedSessions = sessions.filter(
        (s) => s.status === 'Completed' && inRange(s.sessionDate),
      ).length;
      const seminarRegsInPeriod = registrations.filter((r) => inRange(r.createdAt)).length;
      const seminarConversionsInPeriod = registrations.filter(
        (r) => r.leadStatus === 'Converted to Patient' && inRange(r.convertedAt ?? r.createdAt),
      ).length;

      // Expense category breakdown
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
        operationalKpis: {
          newPatients,
          activePatients,
          completedTreatments,
          completedSessions,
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
