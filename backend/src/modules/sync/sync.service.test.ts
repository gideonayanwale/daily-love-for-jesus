import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { SyncService } from './sync.service';

function createService(options: { memberships?: Array<{ groupId: number }>; insertedCount?: number } = {}) {
  let insertedRows: any[] = [];
  let scopedUserId: string | null = null;
  const db = {
    select: () => ({
      from: () => ({
        where: async () => options.memberships ?? [],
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
