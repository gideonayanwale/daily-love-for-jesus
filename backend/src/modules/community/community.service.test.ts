import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseService } from '../../database/database.service';
import { CommunityService } from './community.service';

function createService(options: {
  groupMembership?: unknown[];
  accountRole?: string;
  accountEmail?: string;
  adminUserId?: string;
  adminEmail?: string;
} = {}) {
  const groupRows = options.groupMembership ?? [];
  const accountRows = options.accountRole || options.accountEmail
    ? [{ role: options.accountRole ?? 'user', email: options.accountEmail ?? null }]
    : [];
  const query = (rows: unknown[]) => ({
    from: () => ({
      innerJoin: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
      where: () => ({
        limit: async () => rows,
      }),
    }),
  });
  const db = {
    select: () => query(groupRows),
  };
  const accountDb = {
    select: () => query(accountRows),
  };
  const databaseService = {
    getDb: () => db,
    getAccountDb: () => accountDb,
  } as unknown as DatabaseService;
  const configService = {
    get: (key: string) => key === 'security.adminUserId'
      ? options.adminUserId ?? ''
      : key === 'security.adminEmail'
        ? options.adminEmail ?? ''
        : undefined,
  } as unknown as ConfigService;
  return new CommunityService(databaseService, configService);
}

test('configured Super Admin identity is derived from the server configuration', async () => {
  const service = createService({ adminUserId: 'verified-super-admin', adminEmail: 'owner@example.test', accountEmail: 'owner@example.test' });
  assert.equal(await service.getUserRole('verified-super-admin'), 'superadmin');
  assert.equal(await service.getUserRole('another-user'), 'user');
});

test('a matching Super Admin UUID with a different profile email is denied', async () => {
  const service = createService({
    adminUserId: 'verified-super-admin',
    adminEmail: 'owner@example.test',
    accountEmail: 'different@example.test',
  });
  assert.equal(await service.getUserRole('verified-super-admin'), 'user');
});

test('legacy admin profile values never grant platform authority', async () => {
  const service = createService({ accountRole: 'admin' });
  assert.equal(await service.getUserRole('legacy-admin'), 'user');
});

test('Elevated Admin cannot impersonate a teacher in an unassigned group', async () => {
  const service = createService();
  await assert.rejects(
    () => service.assertGroupRole('elevated-admin-id', 1, ['teacher', 'assistant_teacher']),
    ForbiddenException,
  );
});

test('only an active, explicitly assigned teacher can access teacher-only actions', async () => {
  const service = createService({
    groupMembership: [{ groupId: 1, userId: 'teacher-id', role: 'teacher', status: 'active' }],
  });
  const membership = await service.assertGroupRole('teacher-id', 1, ['teacher', 'assistant_teacher']);
  assert.equal((membership as { role: string }).role, 'teacher');
});

test('active student memberships cannot access teacher-only actions', async () => {
  const service = createService({
    groupMembership: [{ groupId: 1, userId: 'student-id', role: 'student', status: 'active' }],
  });
  await assert.rejects(
    () => service.assertGroupRole('student-id', 1, ['teacher', 'assistant_teacher']),
    ForbiddenException,
  );
});
