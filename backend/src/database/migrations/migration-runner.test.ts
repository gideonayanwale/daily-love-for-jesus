import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { discoverNeonMigrations } from './migration-runner';

test('discovers backend SQL migrations in deterministic filename order', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dlfj-migrations-'));
  try {
    await writeFile(path.join(directory, '20270102_002_second.sql'), 'SELECT 2;');
    await writeFile(path.join(directory, '20270102_001_first.sql'), 'SELECT 1;');
    await writeFile(path.join(directory, 'not-a-migration.sql'), 'SELECT 3;');
    await mkdir(path.join(directory, '20270102_003_directory.sql'));

    const migrations = await discoverNeonMigrations(directory);
    assert.deepEqual(
      migrations.map((migration) => migration.name),
      ['20270102_001_first.sql', '20270102_002_second.sql'],
    );
    assert.equal(migrations[0].checksum.length, 64);
    assert.equal(migrations[0].sql, 'SELECT 1;');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects empty migration files before connecting to a database', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dlfj-empty-migrations-'));
  try {
    await writeFile(path.join(directory, '20270102_001_empty.sql'), '  \n');
    await assert.rejects(
      () => discoverNeonMigrations(directory),
      /20270102_001_empty\.sql is empty/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the chat table migration is additive and discoverable by the backend runner', async () => {
  const migrations = await discoverNeonMigrations();
  assert.ok(migrations.length >= 1, 'at least one backend migration should exist');

  const chatMigration = migrations.find(
    (migration) => migration.name === '20261227_001_restore_chat_tables.sql',
  );
  assert.ok(chatMigration, 'the chat-table migration must be discovered');
  assert.match(chatMigration.sql, /CREATE TABLE IF NOT EXISTS public\.chat_messages/i);
  assert.match(chatMigration.sql, /CREATE TABLE IF NOT EXISTS public\.chat_bulk_snapshots/i);

  // ON DELETE CASCADE is a foreign-key action, not a destructive DELETE statement.
  const executableSql = chatMigration.sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
  assert.doesNotMatch(executableSql, /(?:^|;)\s*(?:DROP|DELETE|TRUNCATE)\s+/im);
});
