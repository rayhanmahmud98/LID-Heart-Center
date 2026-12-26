import express from 'express';
import { rateLimit } from 'express-rate-limit';
import authRoutes from './routes/auth.ts';
import profileRoutes from './routes/profile.ts';
import dashboardRoutes from './routes/dashboard.ts';
import seminarsRoutes from './routes/seminars.ts';
import patientsRoutes from './routes/patients.ts';
import eecpRoutes from './routes/eecp.ts';
import appointmentsRoutes from './routes/appointments.ts';
import paymentsRoutes from './routes/payments.ts';
import providersRoutes from './routes/providers.ts';
import expensesRoutes from './routes/expenses.ts';
import usersRoutes from './routes/users.ts';
import auditRoutes from './routes/audit.ts';
import reportsRoutes from './routes/reports.ts';
import settingsRoutes from './routes/settings.ts';
import doctorsRoutes from './routes/doctors.ts';
import cabinsRoutes from './routes/cabins.ts';
import expenseCategoriesRoutes from './routes/expenseCategories.ts';
import serviceEnrollmentsRoutes from './routes/serviceEnrollments.ts';
import detoxRoutes from './routes/detox.ts';
import dietCardsRoutes from './routes/dietCards.ts';
import { csrfProtect } from './middleware/auth.ts';
import {
  SERVICE_UNAVAILABLE_MESSAGE,
  getRepository,
  isDatabaseUnavailableError,
  isProductionRuntime,
} from './store/index.ts';

export function createApiApp(options?: { disableRateLimit?: boolean }) {
  const app = express();

  app.set('trust proxy', 1);

  // Iframe-compatible security headers (no X-Frame-Options so AI Studio preview works)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '2mb' }));
  app.use('/api', csrfProtect);

  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please wait a minute and try again.' },
  });

  const passwordChangeLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      error: 'Too many password change attempts. Please wait 15 minutes before trying again.',
    },
  });

  const setupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      error: 'Too many setup attempts. Please wait 15 minutes before trying again.',
    },
  });

  app.get('/api/health', async (_req, res) => {
    const repo = getRepository();
    const storage = await repo.getStorageStatus();
    const healthy =
      storage.mode === 'postgresql' ? storage.postgresConnected : !isProductionRuntime();
    res.status(healthy ? 200 : 503).json({
      ok: healthy,
      service: 'lid-heart-center-erp',
      storage,
    });
  });

  if (options?.disableRateLimit) {
    app.use('/api/auth', authRoutes);
    app.use('/api/auth', profileRoutes);
  } else {
    app.use('/api/auth/change-password', passwordChangeLimiter);
    app.use('/api/auth/setup', setupLimiter);
    app.use('/api/auth', authLimiter, authRoutes);
    app.use('/api/auth', authLimiter, profileRoutes);
  }

  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/seminars', seminarsRoutes);
  app.use('/api/patients', patientsRoutes);
  app.use('/api/eecp', eecpRoutes);
  app.use('/api/detox', detoxRoutes);
  app.use('/api/diet-cards', dietCardsRoutes);
  app.use('/api/service-enrollments', serviceEnrollmentsRoutes);
  app.use('/api/doctors', doctorsRoutes);
  app.use('/api/cabins', cabinsRoutes);
  app.use('/api/expense-categories', expenseCategoriesRoutes);
  app.use('/api/appointments', appointmentsRoutes);
  app.use('/api/payments', paymentsRoutes);
  app.use('/api/providers', providersRoutes);
  app.use('/api/expenses', expensesRoutes);
  app.use('/api/admin', usersRoutes);
  app.use('/api/audit-logs', auditRoutes);
  app.use('/api/reports', reportsRoutes);
  app.use('/api/settings', settingsRoutes);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  return app;
}

export function attachErrorHandler(app: express.Express) {
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (isDatabaseUnavailableError(err)) {
        res.status(503).json({ error: SERVICE_UNAVAILABLE_MESSAGE });
        return;
      }
      console.error('Unhandled server error:', err);
      res.status(500).json({ error: 'An internal server error occurred.' });
    },
  );
}
