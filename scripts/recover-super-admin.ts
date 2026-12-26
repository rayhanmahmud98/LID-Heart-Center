import 'dotenv/config';
import readline from 'node:readline';
import { closePostgresPool, isPostgresConfigured } from '../src/db/pool.ts';
import { recoverSuperAdminPassword } from '../src/server/auth/superAdminRecovery.ts';
import { PostgresRepository } from '../src/server/store/postgresStore.ts';

function parseArgs(argv: string[]): { email?: string; reason?: string; operator?: string } {
  const out: { email?: string; reason?: string; operator?: string } = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--email' && argv[i + 1]) {
      out.email = argv[++i];
    } else if (arg === '--reason' && argv[i + 1]) {
      out.reason = argv[++i];
    } else if (arg === '--operator' && argv[i + 1]) {
      out.operator = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: npm run recover:super-admin -- [--email owner@domain.com] [--reason "..."] [--operator "..."]',
          '',
          'Reads the new password and confirmation securely from stdin (hidden prompt when interactive).',
          'Never pass passwords as command-line arguments.',
          'Requires a configured PostgreSQL database (DATABASE_URL or PG* env vars).',
        ].join('\n'),
      );
      process.exit(0);
    } else if (arg.startsWith('--password')) {
      console.error('Refusing --password flag: passwords must be entered via stdin, never CLI arguments.');
      process.exit(1);
    }
  }
  return out;
}

function readHiddenLine(promptText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    let buffer = '';

    stdout.write(promptText);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    };

    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          cleanup();
          stdout.write('\n');
          resolve(buffer);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          stdout.write('\n');
          reject(new Error('Recovery cancelled by operator.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          buffer = buffer.slice(0, -1);
          continue;
        }
        buffer += ch;
      }
    };

    stdin.on('data', onData);
  });
}

async function readTwoPasswordsFromStdin(): Promise<{ newPassword: string; confirmPassword: string }> {
  if (process.stdin.isTTY) {
    const newPassword = await readHiddenLine('Enter new Super Admin password: ');
    const confirmPassword = await readHiddenLine('Confirm new Super Admin password: ');
    return { newPassword, confirmPassword };
  }

  // Non-interactive piped stdin (expects line 1 = newPassword, line 2 = confirmPassword)
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines: string[] = [];
  for await (const line of rl) {
    lines.push(line);
    if (lines.length >= 2) break;
  }
  rl.close();
  return {
    newPassword: lines[0] ?? '',
    confirmPassword: lines[1] ?? '',
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!isPostgresConfigured()) {
    console.error(
      'ERROR: PostgreSQL is not configured. Set DATABASE_URL (or PGHOST/PGDATABASE/PGUSER/PGPASSWORD) before running owner recovery.',
    );
    process.exit(1);
  }

  const { newPassword, confirmPassword } = await readTwoPasswordsFromStdin();
  const repo = new PostgresRepository();

  try {
    const result = await recoverSuperAdminPassword({
      repo,
      newPassword,
      confirmPassword,
      expectedEmail: args.email,
      reason: args.reason,
      operatorLabel: args.operator || process.env['USER'] || 'SERVER_CLI_OPERATOR',
    });

    console.log(
      [
        'Super Admin password recovery succeeded.',
        `Account: ${result.userCode} (${result.email})`,
        `Recovered at: ${result.recoveredAt}`,
        'All existing sessions have been revoked. An immutable audit event has been recorded.',
      ].join('\n'),
    );
  } finally {
    await closePostgresPool();
  }
}

main().catch((err) => {
  console.error('Recovery failed:', err instanceof Error ? err.message : 'Unexpected error');
  process.exit(1);
});
