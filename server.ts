import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { closePostgresPool } from './src/db/pool.ts';
import { attachErrorHandler, createApiApp } from './src/server/app.ts';

async function startServer() {
  const app = createApiApp();
  const PORT = Number(process.env['PORT'] ?? 3000);

  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  attachErrorHandler(app);

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`LID Heart Center ERP server running on http://0.0.0.0:${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Closing HTTP server and PostgreSQL pool...`);

    const forceExitTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out after 10s; exiting.');
      process.exit(1);
    }, 10000);
    forceExitTimer.unref();

    server.close(async (err) => {
      if (err) {
        console.error('Error closing HTTP server:', err);
      }
      try {
        await closePostgresPool();
      } catch (poolErr) {
        console.error('Error closing PostgreSQL pool:', poolErr);
      } finally {
        clearTimeout(forceExitTimer);
        process.exit(err ? 1 : 0);
      }
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
