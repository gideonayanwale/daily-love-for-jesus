import 'dotenv/config';
import { runNeonMigrations } from './migration-runner';

async function main(): Promise<void> {
  const databaseUrl = process.env.NEON_DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      'Set NEON_DATABASE_URL before running migrations. This command only targets the Neon content database.',
    );
  }

  const result = await runNeonMigrations(databaseUrl, {
    onLog: (message) => console.log(`[db:migrate] ${message}`),
  });
  console.log(
    `[db:migrate] Complete. Applied: ${result.applied.length}; already applied: ${result.skipped.length}.`,
  );
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown migration failure';
  console.error(`[db:migrate] ${message}`);
  process.exitCode = 1;
});
