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
  platformSuperAdminId?: string | null;
  accountDbUnavailable?: boolean;
  restProfile?: { role?: string; email?: string | null } | null;
  restUsers?: Array<{ id: string; name?: string | null; email?: string | null; role?: string }>;
} = {}) {
  const groupRows = options.groupMembership ?? [];
  const accountRows = options.accountRole || options.accountEmail
    ? [{ role: options.accountRole ?? 'user', email: options.accountEmail ?? null }]
    : [];
  const query = (rows: unknown[]) => {
    const builder: any = {
      from: () => builder,
      innerJoin: () => builder,
      leftJoin: () => builder,
      where: () => builder,
      orderBy: () => builder,
      limit: async () => rows,
      then: (resolve: (value: unknown[]) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve(rows).then(resolve, reject),
    };
    return builder;
  };
  const db = {
    select: () => query(groupRows),
  };
  const accountDb = {
    select: () => {
      if (options.accountDbUnavailable) throw new Error('direct database unavailable');
      return query(accountRows);
    },
  };
  const databaseService = {
    getDb: () => db,
    withReadingLogsDb: async (_userId: string, operation: (tx: any) => Promise<any>) => operation(db),
    getAccountDb: () => accountDb,
    getAccountRestClient: () => ({
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: table === 'platform_admin_settings'
                ? { super_admin_user_id: options.platformSuperAdminId ?? options.adminUserId ?? null }
                : options.restProfile ?? null,
              error: null,
            }),
          }),
          order: async () => ({
            data: (options.restUsers ?? []).map((user) => ({
              ...user,
              avatar: null,
              phone: null,
              whatsapp_number: null,
              created_at: '2026-12-01T00:00:00.000Z',
              last_sign_in_at: '2026-12-02T00:00:00.000Z',
            })),
            error: null,
          }),
        }),
      }),
    }),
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

test('Super Admin authority is derived from the platform settings row', async () => {
  const service = createService({
    platformSuperAdminId: 'verified-super-admin',
    accountRole: 'user',
    accountEmail: 'owner@example.test',
  });
  assert.equal(await service.getUserRole('verified-super-admin'), 'superadmin');
  assert.equal(await service.getUserRole('another-user'), 'user');
});

test('a stored superadmin profile without the platform settings pointer is not privileged', async () => {
  const service = createService({
    platformSuperAdminId: 'different-super-admin',
    accountRole: 'superadmin',
    accountEmail: 'owner@example.test',
  });
  assert.equal(await service.getUserRole('verified-super-admin'), 'user');
});

test('Admin remains a scoped platform role and cannot impersonate Super Admin', async () => {
  const service = createService({ accountRole: 'admin', platformSuperAdminId: 'different-super-admin' });
  assert.equal(await service.getUserRole('legacy-admin'), 'admin');
});

test('platform Super Admin authority survives a direct account database outage', async () => {
  const service = createService({
    accountDbUnavailable: true,
    restProfile: { role: 'user', email: 'owner@example.test' },
    platformSuperAdminId: 'verified-super-admin',
  });
  assert.equal(await service.getUserRole('verified-super-admin'), 'superadmin');
});

test('Elevated Admin role is read from Supabase REST when PostgreSQL is unavailable', async () => {
  const service = createService({
    accountDbUnavailable: true,
    restProfile: { role: 'elevated_admin', email: 'admin@example.test' },
    platformSuperAdminId: 'current-super-admin',
  });
  assert.equal(await service.getUserRole('elevated-admin-id'), 'elevated_admin');
});

test('Super Admin directory falls back to Supabase REST when direct PostgreSQL reads fail', async () => {
  const service = createService({
    accountDbUnavailable: true,
    restProfile: { role: 'user', email: 'owner@example.test' },
    restUsers: [{ id: 'member-id', name: 'Member', email: 'member@example.test', role: 'user' }],
    platformSuperAdminId: 'verified-super-admin',
  });
  const users = await service.getAllUsersAndAdmins('verified-super-admin');
  assert.equal(users.length, 1);
  assert.equal(users[0].id, 'member-id');
  assert.equal(users[0].role, 'user');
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
