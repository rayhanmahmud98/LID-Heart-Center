import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import {
  formatDhakaDisplayDateTime,
  formatDhakaYyMmDd,
  formatVoucherNumber,
} from '../../shared/documentNumber.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import { bdtToPaisa, numberToWordsBDT } from '../../shared/money.ts';
import { expenseCreateSchema } from '../../shared/validation.ts';

const router = Router();

const rejectSchema = z.object({
  reason: z.string().trim().min(5, 'Rejection reason is required').max(400),
});

router.get('/', requireAuth, requirePermission('expenses.view', 'Expenses'), async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const category = String(req.query.category ?? '').trim();
    const status = String(req.query.status ?? '').trim();

    const repo = getRepository();
    const { expenses, categories } = await repo.withTransaction(async (tx) => {
      const [expList, catList] = await Promise.all([
        tx.listExpenses(),
        tx.listExpenseCategories(),
      ]);
      return { expenses: expList, categories: catList };
    });

    const filtered = expenses.filter((e) => {
      if (category && category !== 'ALL' && e.category !== category && e.categoryId !== category) {
        return false;
      }
      if (status && status !== 'ALL' && e.status !== status) return false;
      if (!q) return true;
      return (
        e.voucherNumber.toLowerCase().includes(q) ||
        e.expenseCode.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        e.paidTo.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q)
      );
    });

    const categoryTotals = new Map<string, number>();
    for (const e of filtered.filter((x) => x.status === 'Approved')) {
      categoryTotals.set(e.category, (categoryTotals.get(e.category) ?? 0) + e.amountPaisa);
    }

    res.json({
      expenses: filtered,
      categories,
      categorySummary: Array.from(categoryTotals.entries()).map(([cat, totalPaisa]) => ({
        category: cat,
        totalPaisa,
      })),
    });
  } catch (err) {
    console.error('Expenses list error:', err);
    res.status(500).json({ error: 'Unable to load expenses.' });
  }
});

router.post('/', requireAuth, requirePermission('expenses.create', 'Expenses'), async (req: AuthenticatedRequest, res) => {
  const parsed = expenseCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid expense input' });
    return;
  }

  if (!parsed.data.categoryId && !parsed.data.category) {
    res.status(400).json({ error: 'Expense category is required.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const result = await repo.withTransaction(async (tx) => {
      const [existing, categories, settings] = await Promise.all([
        tx.listExpenses(),
        tx.listExpenseCategories(),
        tx.getSettings(),
      ]);

      const catMatch = parsed.data.categoryId
        ? categories.find((c) => c.id === parsed.data.categoryId)
        : categories.find(
            (c) =>
              c.name.toLowerCase() === parsed.data.category!.trim().toLowerCase() ||
              c.code.toLowerCase() === parsed.data.category!.trim().toLowerCase(),
          );
      if (!catMatch) {
        return { status: 400 as const, error: 'Selected expense category does not exist.' };
      }
      if (catMatch.status === 'Inactive') {
        return {
          status: 409 as const,
          error: `Expense category "${catMatch.name}" is Inactive and cannot be used for new expenses.`,
        };
      }

      const nowIso = new Date().toISOString();
      const yyMmDd = formatDhakaYyMmDd(nowIso);
      const dailySerial = await tx.nextDailyDocumentSerial('VOUCHER', yyMmDd);
      const seq = nextSequenceFromCodes(existing.map((e) => e.expenseCode));
      const voucherNumber = formatVoucherNumber({
        prefix: settings.voucherPrefix ?? 'VCH',
        yyMmDd,
        dailySerial,
        staffCode: actor.userCode,
      });

      const created = {
        id: `exp-${crypto.randomUUID().slice(0, 8)}`,
        expenseCode: `EXP-${String(seq).padStart(4, '0')}`,
        voucherNumber,
        expenseDate: parsed.data.expenseDate,
        category: catMatch.name,
        categoryId: catMatch.id,
        description: parsed.data.description,
        amountPaisa: bdtToPaisa(parsed.data.amountBdt),
        paymentMethod: parsed.data.paymentMethod,
        cashSource: parsed.data.cashSource,
        paidTo: parsed.data.paidTo,
        payeePhone: parsed.data.payeePhone,
        reference: parsed.data.reference,
        recordedById: actor.id,
        recordedByName: actor.name,
        recordedByCode: actor.userCode,
        printCount: 0,
        lastPrintedAt: null,
        approvedById: null,
        approvedByName: null,
        approvedAt: null,
        status: 'Pending Approval' as const,
        rejectionReason: '',
        notes: parsed.data.notes,
        createdAt: nowIso,
      };
      await tx.insertExpense(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'EXPENSE_CREATE',
          module: 'Expenses',
          recordType: 'Expense',
          recordId: created.id,
          description: `Recorded expense ${created.voucherNumber} (${created.category}) for ${created.paidTo}.`,
          newValues: {
            voucherNumber: created.voucherNumber,
            category: created.category,
            categoryId: created.categoryId,
            cashSource: created.cashSource,
            amountPaisa: created.amountPaisa,
            status: created.status,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return { status: 201 as const, expense: created };
    });

    if (result.status !== 201) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ expense: result.expense });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to record expense.' });
  }
});

router.patch('/:id', requireAuth, requirePermission('expenses.edit', 'Expenses'), async (req: AuthenticatedRequest, res) => {
  const parsed = expenseCreateSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid expense update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findExpenseById(String(req.params.id));
      if (!existing) return { status: 404 as const, error: 'Expense not found.' };
      if (existing.status === 'Approved') {
        return { status: 409 as const, error: 'Approved expense records cannot be edited or deleted.' };
      }

      let nextCategory = existing.category;
      let nextCategoryId = existing.categoryId ?? null;
      if (parsed.data.categoryId !== undefined || parsed.data.category !== undefined) {
        const categories = await tx.listExpenseCategories();
        const catMatch = parsed.data.categoryId
          ? categories.find((c) => c.id === parsed.data.categoryId)
          : categories.find(
              (c) =>
                c.name.toLowerCase() === (parsed.data.category ?? '').trim().toLowerCase() ||
                c.code.toLowerCase() === (parsed.data.category ?? '').trim().toLowerCase(),
            );
        if (!catMatch) {
          return { status: 400 as const, error: 'Selected expense category does not exist.' };
        }
        if (catMatch.status === 'Inactive') {
          return {
            status: 409 as const,
            error: `Expense category "${catMatch.name}" is Inactive and cannot be assigned.`,
          };
        }
        nextCategory = catMatch.name;
        nextCategoryId = catMatch.id;
      }

      const wasRejected = existing.status === 'Rejected';
      const next = {
        ...existing,
        expenseDate: parsed.data.expenseDate ?? existing.expenseDate,
        category: nextCategory,
        categoryId: nextCategoryId,
        description: parsed.data.description ?? existing.description,
        amountPaisa: parsed.data.amountBdt !== undefined ? bdtToPaisa(parsed.data.amountBdt) : existing.amountPaisa,
        paymentMethod: parsed.data.paymentMethod ?? existing.paymentMethod,
        cashSource: parsed.data.cashSource ?? existing.cashSource ?? 'Counter Cash',
        paidTo: parsed.data.paidTo ?? existing.paidTo,
        payeePhone: parsed.data.payeePhone ?? existing.payeePhone ?? '',
        reference: parsed.data.reference ?? existing.reference,
        notes: parsed.data.notes ?? existing.notes,
        status: wasRejected ? ('Pending Approval' as const) : existing.status,
        approvedById: wasRejected ? null : existing.approvedById,
        approvedByName: wasRejected ? null : existing.approvedByName,
        approvedAt: wasRejected ? null : existing.approvedAt,
        rejectionReason: wasRejected ? '' : existing.rejectionReason,
      };
      await tx.updateExpense(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: wasRejected ? 'EXPENSE_RESUBMIT' : 'EXPENSE_UPDATE',
          module: 'Expenses',
          recordType: 'Expense',
          recordId: existing.id,
          description: wasRejected
            ? `Corrected rejected expense ${existing.voucherNumber} and resubmitted for approval.`
            : `Updated pending expense ${existing.voucherNumber}.`,
          previousValues: {
            amountPaisa: existing.amountPaisa,
            category: existing.category,
            status: existing.status,
          },
          newValues: {
            amountPaisa: next.amountPaisa,
            category: next.category,
            status: next.status,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return { status: 200 as const, expense: next };
    });

    if (result.status !== 200) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ expense: result.expense });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update expense.' });
  }
});

router.post('/:id/approve', requireAuth, requirePermission('expenses.approve', 'Expenses'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findExpenseById(String(req.params.id));
      if (!existing) throw new Error('Expense not found.');
      if (existing.status !== 'Pending Approval') {
        throw new Error(`Expense is already ${existing.status}.`);
      }
      const next = {
        ...existing,
        status: 'Approved' as const,
        approvedById: actor.id,
        approvedByName: actor.name,
        approvedAt: new Date().toISOString(),
      };
      await tx.updateExpense(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'EXPENSE_APPROVE',
          module: 'Expenses',
          recordType: 'Expense',
          recordId: existing.id,
          description: `Approved expense voucher ${existing.voucherNumber}.`,
          previousValues: { status: existing.status },
          newValues: { status: 'Approved', approvedBy: actor.name },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ expense: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to approve expense.' });
  }
});

router.post('/:id/reject', requireAuth, requirePermission('expenses.approve', 'Expenses'), async (req: AuthenticatedRequest, res) => {
  const parsed = rejectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Rejection reason required.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findExpenseById(String(req.params.id));
      if (!existing) throw new Error('Expense not found.');
      if (existing.status !== 'Pending Approval') {
        throw new Error(`Only Pending Approval expenses can be rejected.`);
      }
      const next = {
        ...existing,
        status: 'Rejected' as const,
        approvedById: actor.id,
        approvedByName: actor.name,
        approvedAt: new Date().toISOString(),
        rejectionReason: parsed.data.reason,
      };
      await tx.updateExpense(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'EXPENSE_REJECT',
          module: 'Expenses',
          recordType: 'Expense',
          recordId: existing.id,
          description: `Rejected expense voucher ${existing.voucherNumber}.`,
          previousValues: { status: existing.status },
          newValues: { status: 'Rejected', rejectionReason: parsed.data.reason },
          success: true,
          reason: parsed.data.reason,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    res.json({ expense: updated });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to reject expense.' });
  }
});

router.get('/:id/voucher', requireAuth, requirePermission('expenses.view', 'Expenses'), async (req, res) => {
  try {
    const repo = getRepository();
    const voucher = await repo.withTransaction(async (tx) => {
      const exp = await tx.findExpenseById(String(req.params.id));
      if (!exp) return null;
      const [settings, recordedByUser] = await Promise.all([
        tx.getSettings(),
        tx.findUserById(exp.recordedById),
      ]);
      const printCount = exp.printCount ?? 0;
      const approvedDt = exp.approvedAt ? formatDhakaDisplayDateTime(exp.approvedAt) : null;

      return {
        expenseId: exp.id,
        clinicName: settings.clinicName,
        clinicAddress: settings.address,
        clinicPhone: settings.phone,
        clinicEmail: settings.email,
        logoUrl: settings.logoUrl ?? '',
        receiptHeaderSubtitle:
          settings.receiptHeaderSubtitle ?? 'Non-Invasive Cardiology & EECP Center',
        voucherFooterText:
          settings.voucherFooterText ??
          'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
        voucherPreparedLabel: settings.voucherPreparedLabel ?? 'PREPARED BY',
        voucherReceivedLabel: settings.voucherReceivedLabel ?? 'RECEIVED BY',
        voucherApprovedLabel: settings.voucherApprovedLabel ?? 'APPROVED BY',
        defaultPrintMode: settings.defaultPrintMode ?? 'a4-dual',
        currencySymbol: settings.currencySymbol,
        voucherNumber: exp.voucherNumber,
        expenseCode: exp.expenseCode,
        expenseDate: exp.expenseDate,
        category: exp.category,
        cashSource: exp.cashSource ?? 'Counter Cash',
        paidTo: exp.paidTo,
        payeePhone: exp.payeePhone ?? '',
        description: exp.description,
        reference: exp.reference,
        amountPaisa: exp.amountPaisa,
        amountInWords: numberToWordsBDT(exp.amountPaisa),
        status: exp.status,
        preparedByName: exp.recordedByName,
        preparedByStaffId: exp.recordedByCode ?? recordedByUser?.userCode ?? '—',
        approvedByName: exp.status === 'Approved' ? exp.approvedByName : null,
        approvedDate: exp.status === 'Approved' && approvedDt ? approvedDt.date : null,
        printCount,
        isReprint: printCount > 0,
        lastPrintedAt: exp.lastPrintedAt ?? null,
      };
    });
    if (!voucher) {
      res.status(404).json({ error: 'Expense voucher not found.' });
      return;
    }
    res.json({ voucher });
  } catch (err) {
    console.error('Voucher fetch error:', err);
    res.status(500).json({ error: 'Unable to load expense voucher.' });
  }
});

router.post('/:id/print', requireAuth, requirePermission('expenses.view', 'Expenses'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const result = await repo.withTransaction(async (tx) => {
      const nowIso = new Date().toISOString();
      const recorded = await tx.recordExpensePrint(String(req.params.id), nowIso);
      if (!recorded) return null;
      const isReprint = recorded.previousPrintCount > 0;
      const printCount = recorded.expense.printCount ?? recorded.previousPrintCount + 1;
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: isReprint ? 'VOUCHER_REPRINT' : 'VOUCHER_PRINT',
          module: 'Expenses',
          recordType: 'Expense',
          recordId: recorded.expense.id,
          description: `${isReprint ? 'Reprinted' : 'Printed'} expense voucher ${recorded.expense.voucherNumber} (copy #${printCount}).`,
          newValues: {
            voucherNumber: recorded.expense.voucherNumber,
            printCount,
            printLabel: isReprint ? 'REPRINT' : 'ORIGINAL',
            printedMode: req.body?.printMode === 'a5-single' ? 'a5-single' : 'a4-dual',
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return {
        voucherNumber: recorded.expense.voucherNumber,
        printCount,
        isReprint,
        printedAt: nowIso,
      };
    });
    if (!result) {
      res.status(404).json({ error: 'Expense voucher not found.' });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('Voucher print log error:', err);
    res.status(500).json({ error: 'Unable to record voucher print event.' });
  }
});

export default router;
