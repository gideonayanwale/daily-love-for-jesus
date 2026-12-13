import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseService } from '../../database/database.service';
import * as schema from '@db/schema';
import { CommunityService, type ReadingLogItemDto } from './community.service';

type HarnessOptions = {
  replicatedProfiles?: Array<{ id: string }>;
  memberships?: Array<{ id: number }>;
  assignments?: Array<{ id: number }>;
  existingLogs?: Array<{ userId: string; clientLogId: string }>;
  existingSubmissions?: Array<{ id: number; status: string }>;
  existingProgress?: Array<{ id: number }>;
};

function createHarness(options: HarnessOptions = {}) {
  const inserts: Array<{ table: unknown; values: unknown }> = [];
  const db = {
    select: () => {
      let selectedTable: unknown;
      return {
        from(table: unknown) { selectedTable = table; return this; },
        where() { return this; },
        limit: async () => {
          if (selectedTable === schema.users) return options.replicatedProfiles ?? [{ id: 'student-1' }];
          if (selectedTable === schema.groupMembers) return options.memberships ?? [{ id: 1 }];
          if (selectedTable === schema.bibleBooks) return [{ id: 1, chapters: 50 }];
          if (selectedTable === schema.userReadingProgress) return options.existingProgress ?? [];
          if (selectedTable === schema.readingAssignments) return options.assignments ?? [{ id: 12 }];
          if (selectedTable === schema.readingLogs) return options.existingLogs ?? [];
          if (selectedTable === schema.assignmentSubmissions) return options.existingSubmissions ?? [];
          return [];
        },
      };
    },
    insert: (table: unknown) => ({
      values: async (values: unknown) => { inserts.push({ table, values }); return []; },
    }),
    update: () => ({ set: () => ({ where: async () => [] }) }),
  };
  const service = new CommunityService(
    { getDb: () => db } as unknown as DatabaseService,
    {} as ConfigService,
  );
  return { service, inserts };
}

function assignmentLog(overrides: Partial<ReadingLogItemDto> = {}): ReadingLogItemDto {
  return {
    contentId: 'reading-assignment:12:bible:1:1',
    contentType: 'reading_assignment',
    bookNumber: 1,
    chapter: 1,
    groupId: 7,
    assignmentId: 12,
    timeSpent: 45,
    scrollDepth: 88,
    completedAt: new Date().toISOString(),
    clientLogId: 'web_test-reading-log-001',
    ...overrides,
  };
}

test('assigned Bible reading sync stores a reading log and submits the assignment', async () => {
  const harness = createHarness();
  const result = await harness.service.syncTracking('student-1', [assignmentLog()]);
  assert.equal(result.success, true);
  assert.equal(result.syncedCount, 1);
  assert.equal(harness.inserts.length, 3);
  assert.equal(harness.inserts[0].table, schema.readingLogs);
  assert.equal(harness.inserts[1].table, schema.userReadingProgress);
  assert.equal(harness.inserts[2].table, schema.assignmentSubmissions);
  assert.equal((harness.inserts[2].values as { status: string }).status, 'submitted');
});

test('ordinary Bible chapter sync updates personal reading progress without a class group', async () => {
  const harness = createHarness();
  const log = assignmentLog({
    contentId: 'bible:1:1',
    contentType: 'bible_chapter',
    groupId: undefined,
    assignmentId: undefined,
  });
  const result = await harness.service.syncTracking('student-1', [log]);
  assert.equal(result.syncedCount, 1);
  assert.equal(harness.inserts.length, 2);
  assert.equal(harness.inserts[0].table, schema.readingLogs);
  assert.equal(harness.inserts[1].table, schema.userReadingProgress);
});

test('assigned reading cannot be recorded for a group the user has left', async () => {
  const harness = createHarness({ memberships: [] });
  await assert.rejects(() => harness.service.syncTracking('student-1', [assignmentLog()]), ForbiddenException);
  assert.equal(harness.inserts.length, 0);
});

test('assignment context must match a published assignment in the same group and chapter', async () => {
  const harness = createHarness({ assignments: [] });
  await assert.rejects(() => harness.service.syncTracking('student-1', [assignmentLog()]), ForbiddenException);
  assert.equal(harness.inserts.length, 0);
});

test('reading log identifiers respect the database varchar limits', async () => {
  const harness = createHarness();
  await assert.rejects(
    () => harness.service.syncTracking('student-1', [assignmentLog({ assignmentId: undefined, groupId: undefined, contentType: 'bible_chapter', contentId: 'x'.repeat(101) })]),
    BadRequestException,
  );
  assert.equal(harness.inserts.length, 0);
});

test('cross-account client log ID collisions return a conflict instead of a database error', async () => {
  const harness = createHarness({ existingLogs: [{ userId: 'another-user', clientLogId: 'web_test-reading-log-001' }] });
  await assert.rejects(
    () => harness.service.syncTracking('student-1', [assignmentLog({ assignmentId: undefined, groupId: undefined, contentType: 'bible_chapter' })]),
    ConflictException,
  );
  assert.equal(harness.inserts.length, 0);
});
test('progress remains queued when the Supabase account has not replicated to Neon yet', async () => {
  const harness = createHarness({ replicatedProfiles: [] });
  await assert.rejects(
    () => harness.service.syncTracking('student-1', [assignmentLog()]),
    ServiceUnavailableException,
  );
  assert.equal(harness.inserts.length, 0);
});
