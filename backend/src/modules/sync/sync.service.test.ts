import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { inspect } from 'node:util';
import { SyncService } from './sync.service';

function createService(options: { memberships?: Array<{ groupId: number }>; insertedCount?: number } = {}) {
  let insertedRows: any[] = [];
  let scopedUserId: string | null = null;
  const updates: Array<{ values: Record<string, unknown>; table: unknown; where?: unknown }> = [];
  const db = {
    select: () => ({
      from: () => ({
        where: async () => options.memberships ?? [],
      }),
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: async (where: unknown) => { updates.push({ table, values, where }); return []; },
      }),
    }),
    insert: () => ({
      values: (rows: any[]) => {
        insertedRows = rows;
        return {
          onConflictDoNothing: () => ({
            returning: async () => Array.from({ length: options.insertedCount ?? rows.length }, (_, index) => ({ id: index + 1 })),
          }),
        };
      },
    }),
  };
  const databaseService = {
    getContentDb: () => db,
    withReadingLogsDb: async (userId: string, operation: (tx: any) => Promise<any>) => {
      scopedUserId = userId;
      return operation(db);
    },
  } as any;
  return {
    service: new SyncService(databaseService),
    inserted: () => insertedRows,
    scopedUserId: () => scopedUserId,
    updates: () => updates,
  };
}

const sample = {
  contentId: 'bible:40:5',
  contentType: 'bible_chapter',
  bookNumber: 40,
  chapter: 5,
  translationCode: 'OYCB',
  startVerse: 1,
  endVerse: 48,
  timeSpent: 120,
  versesRead: 48,
  scrollDepth: 100,
  completedAt: new Date().toISOString(),
  clientLogId: 'mobile_log_12345678',
};

test('reading sync binds rows to the verified account, not a client-supplied user ID', async () => {
  const { service, inserted, scopedUserId } = createService();
  const result = await service.syncReadingLogs('verified-user-id', [{ ...sample, userId: 'attacker-id' }]);
  assert.deepEqual(result, { syncedCount: 1, acceptedCount: 1 });
  assert.equal(inserted()[0].userId, 'verified-user-id');
  assert.equal(scopedUserId(), 'verified-user-id');
  assert.match(inserted()[0].sessionId, /^[0-9a-f-]{36}$/i);
  assert.equal(inserted()[0].versesRead, 48);
  assert.equal(inserted()[0].contentType, 'bible_chapter');
  assert.equal(inserted()[0].translationCode, 'OYCB');
  assert.equal(inserted()[0].translation, 'OYCB');
  assert.equal(inserted()[0].startVerse, 1);
  assert.equal(inserted()[0].endVerse, 48);
});

test('reading sync rejects malformed records and oversized batches', async () => {
  const { service } = createService();
  await assert.rejects(() => service.syncReadingLogs('verified-user-id', [{ ...sample, timeSpent: -1 }]), BadRequestException);
  await assert.rejects(() => service.syncReadingLogs('verified-user-id', [{ ...sample, startVerse: 20, endVerse: 10 }]), BadRequestException);
  await assert.rejects(() => service.syncReadingLogs('verified-user-id', Array.from({ length: 101 }, (_, index) => ({ ...sample, clientLogId: `mobile_log_${index.toString().padStart(8, '0')}` }))), BadRequestException);
});

test('reading sync rejects group records when the verified user is not an active member', async () => {
  const { service } = createService({ memberships: [] });
  await assert.rejects(() => service.syncReadingLogs('verified-user-id', [{ ...sample, groupId: 77 }]), BadRequestException);
});

test('reading sync accepts records for an active group member', async () => {
  const { service, inserted } = createService({ memberships: [{ groupId: 77 }] });
  const result = await service.syncReadingLogs('verified-user-id', [{ ...sample, groupId: 77 }]);
  assert.equal(result.syncedCount, 1);
  assert.equal(inserted()[0].groupId, 77);
});


const sampleMobileEvent = {
  clientEventId: 'evt_mobile_123456789',
  eventType: 'navigation.screen_changed',
  payload: { screen: 'Bible' },
  occurredAt: new Date().toISOString(),
};

test('mobile activity sync binds event rows to the verified account and acknowledges retries', async () => {
  const { service, inserted } = createService();
  const result = await service.syncMobileActivityEvents('verified-user-id', [
    { ...sampleMobileEvent, userId: 'untrusted-client-user-id' },
  ]);
  assert.deepEqual(result.acknowledgedEventIds, [sampleMobileEvent.clientEventId]);
  assert.equal(result.acceptedCount, 1);
  assert.equal(inserted()[0].userId, 'verified-user-id');
  assert.equal(inserted()[0].clientEventId, sampleMobileEvent.clientEventId);
  assert.equal(inserted()[0].eventType, sampleMobileEvent.eventType);
  assert.deepEqual(inserted()[0].payload, sampleMobileEvent.payload);
});

test('mobile activity sync rejects malformed events, oversized batches and oversized payloads', async () => {
  const { service } = createService();
  await assert.rejects(
    () => service.syncMobileActivityEvents('verified-user-id', [{ ...sampleMobileEvent, eventType: 'x' }]),
    BadRequestException,
  );
  await assert.rejects(
    () => service.syncMobileActivityEvents('verified-user-id', Array.from({ length: 101 }, (_, index) => ({
      ...sampleMobileEvent, clientEventId: `evt_mobile_${index}_123456`,
    }))),
    BadRequestException,
  );
  await assert.rejects(
    () => service.syncMobileActivityEvents('verified-user-id', [{
      ...sampleMobileEvent, payload: { large: 'x'.repeat(65 * 1024) },
    }]),
    BadRequestException,
  );
});


test('offline notification mark-read commands replay only as the verified account', async () => {
  const { service, updates } = createService();
  const result = await service.syncMobileActivityEvents('verified-user-id', [
    {
      clientEventId: 'evt_notification_read_123456',
      eventType: 'notification.mark_read',
      payload: { notificationId: 27 },
      occurredAt: new Date().toISOString(),
    },
    {
      clientEventId: 'evt_notification_all_123456',
      eventType: 'notification.mark_all_read',
      payload: { createdBefore: '2027-01-02T16:30:00.000Z' },
      occurredAt: '2027-01-02T16:30:00.000Z',
    },
  ]);
  assert.equal(result.acceptedCount, 2);
  assert.equal(updates().length, 2);
  assert.deepEqual(updates().map((update) => update.values), [{ isRead: true }, { isRead: true }]);
  const markAllCondition = inspect(updates()[1].where, { depth: 8 });
  assert.match(markAllCondition, /created_at/);
  assert.match(markAllCondition, /2027-01-02T16:30:00\.000Z/);
});

test('offline notification mark-read rejects invalid IDs before creating activity rows', async () => {
  const { service, inserted, updates } = createService();
  await assert.rejects(
    () => service.syncMobileActivityEvents('verified-user-id', [{
      clientEventId: 'evt_notification_bad_123456',
      eventType: 'notification.mark_read',
      payload: { notificationId: '27' },
      occurredAt: new Date().toISOString(),
    }]),
    BadRequestException,
  );
  assert.equal(inserted().length, 0);
  assert.equal(updates().length, 0);
});
