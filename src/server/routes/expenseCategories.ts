import crypto from 'node:crypto';
import { Router } from 'express';
import {
  buildAuditLog,
  getClientIp,
  requireAnyPermission,
  requireAuth,
  requirePermission,
  requireSuperAdmin,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import { expenseCategoryManageSchema } from '../../shared/validation.ts';

const router = Router();

router.get(
  '/',
  requireAuth,
  requireAnyPermission(
    ['expenses.view', 'expenses.create', 'expenses.categories.manage'],
    'Expenses',
  ),
  async (req, res) => {
    try {
      const statusFilter = String(req.query.status ?? '').trim();
      const repo = getRepository();
      const categories = await repo.withTransaction(async (tx) => tx.listExpenseCategories());
      const filtered =
        statusFilter && statusFilter !== 'ALL'
          ? categories.filter((c) => c.status === statusFilter)
          : categories;
      res.json({ categories: filtered });
    } catch (err) {
      console.error('Expense categories list error:', err);
      res.status(500).json({ error: 'Unable to load expense categories.' });
    }
  },
);

router.post(
  '/',
  requireAuth,
  requireSuperAdmin('Expenses'),
  requirePermission('expenses.categories.manage', 'Expenses'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = expenseCategoryManageSchema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: parsed.error.issues[0]?.message ?? 'Invalid expense category data.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.listExpenseCategories();
        if (
          existing.some(
            (c) => c.name.trim().toLowerCase() === parsed.data.name.trim().toLowerCase(),
          )
        ) {
          return {
            status: 409 as const,
            error: `Expense category "${parsed.data.name}" already exists.`,
          };
        }

        const seq = nextSequenceFromCodes(existing.map((c) => c.code));
        const now = new Date().toISOString();
        const created = {
          id: `cat-${crypto.randomUUID().slice(0, 8)}`,
          code: `CAT-${String(seq).padStart(3, '0')}`,
          name: parsed.data.name,
          description: parsed.data.description,
          isSystem: false,
          status: parsed.data.status,
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        };
        await tx.insertExpenseCategory(created);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'EXPENSE_CATEGORY_CREATE',
            module: 'Expenses',
            recordType: 'ExpenseCategory',
            recordId: created.id,
            description: `Created expense category ${created.name} (${created.code}).`,
            newValues: { code: created.code, name: created.name, status: created.status },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 201 as const, category: created };
      });
      if (result.status !== 201) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ category: result.category });
    } catch (err) {
      res
        .status(400)
        .json({ error: err instanceof Error ? err.message : 'Unable to create expense category.' });
    }
  },
);

router.patch(
  '/:id',
  requireAuth,
  requireSuperAdmin('Expenses'),
  requirePermission('expenses.categories.manage', 'Expenses'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = expenseCategoryManageSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: parsed.error.issues[0]?.message ?? 'Invalid expense category update.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.findExpenseCategoryById(String(req.params.id));
        if (!existing) return { status: 404 as const, error: 'Expense category not found.' };

        const nextName = parsed.data.name ?? existing.name;
        const all = await tx.listExpenseCategories();
        if (
          all.some(
            (c) => c.id !== existing.id && c.name.trim().toLowerCase() === nextName.trim().toLowerCase(),
          )
        ) {
          return {
            status: 409 as const,
            error: `Expense category "${nextName}" already exists.`,
          };
        }

        const next = {
          ...existing,
          name: nextName,
          description: parsed.data.description ?? existing.description,
          status: parsed.data.status ?? existing.status,
          updatedAt: new Date().toISOString(),
        };
        await tx.updateExpenseCategory(next);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'EXPENSE_CATEGORY_UPDATE',
            module: 'Expenses',
            recordType: 'ExpenseCategory',
            recordId: existing.id,
            description: `Updated expense category ${next.name} (status: ${next.status}).`,
            previousValues: { name: existing.name, status: existing.status },
            newValues: { name: next.name, status: next.status },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 200 as const, category: next };
      });
      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ category: result.category });
    } catch (err) {
      res
        .status(400)
        .json({ error: err instanceof Error ? err.message : 'Unable to update expense category.' });
    }
  },
);

router.delete(
  '/:id',
  requireAuth,
  requireSuperAdmin('Expenses'),
  requirePermission('expenses.categories.manage', 'Expenses'),
  async (req: AuthenticatedRequest, res) => {
    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.findExpenseCategoryById(String(req.params.id));
        if (!existing) return { status: 404 as const, error: 'Expense category not found.' };

        const expenses = await tx.listExpenses();
        const inUse = expenses.some(
          (e) =>
            e.categoryId === existing.id ||
            e.category.trim().toLowerCase() === existing.name.trim().toLowerCase(),
        );
        if (inUse) {
          return {
            status: 409 as const,
            error:
              'Cannot delete expense category because historical expense records reference it. Deactivate it instead.',
          };
        }

        await tx.deleteExpenseCategory(existing.id);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'EXPENSE_CATEGORY_DELETE',
            module: 'Expenses',
            recordType: 'ExpenseCategory',
            recordId: existing.id,
            description: `Deleted unused expense category ${existing.name} (${existing.code}).`,
            previousValues: { code: existing.code, name: existing.name },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return { status: 200 as const, deleted: true };
      });
      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch (err) {
      res
        .status(409)
        .json({ error: err instanceof Error ? err.message : 'Unable to delete expense category.' });
    }
  },
);

export default router;
