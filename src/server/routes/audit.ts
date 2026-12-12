import { Router } from 'express';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';

const router = Router();

// Append-only Audit Logs: read/search/filter only. No PUT/PATCH/DELETE endpoints exist.
router.get('/', requireAuth, requirePermission('audit.view', 'AuditLogs'), async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const moduleFilter = String(req.query.module ?? '').trim();
    const actionFilter = String(req.query.action ?? '').trim();
    const resultFilter = String(
      req.query.result ??
        (req.query.success === 'false' ? 'FAILURE' : req.query.success === 'true' ? 'SUCCESS' : ''),
    ).trim();
    const dateFrom = String(req.query.from ?? '').trim();
    const dateTo = String(req.query.to ?? '').trim();

    const repo = getRepository();
    const logs = await repo.withTransaction(async (tx) => tx.listAuditLogs());

    const filtered = logs.filter((l) => {
      if (moduleFilter && moduleFilter !== 'ALL' && l.module !== moduleFilter) return false;
      if (actionFilter && actionFilter !== 'ALL' && l.action !== actionFilter) return false;
      if (resultFilter === 'SUCCESS' && !l.success) return false;
      if (resultFilter === 'FAILURE' && l.success) return false;
      const logDate = l.timestamp.slice(0, 10);
      if (dateFrom && logDate < dateFrom) return false;
      if (dateTo && logDate > dateTo) return false;
      if (!q) return true;
      return (
        l.userName.toLowerCase().includes(q) ||
        l.recordId.toLowerCase().includes(q) ||
        l.description.toLowerCase().includes(q) ||
        l.auditCode.toLowerCase().includes(q)
      );
    });

    const modules = Array.from(new Set(logs.map((l) => l.module))).sort();
    const actions = Array.from(new Set(logs.map((l) => l.action))).sort();

    res.json({ logs: filtered, modules, actions });
  } catch (err) {
    console.error('Audit log error:', err);
    res.status(500).json({ error: 'Unable to load audit logs.' });
  }
});

export default router;
