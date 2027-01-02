import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as schema from '@db/schema';
import { TelegramService } from './telegram.service';

test('Telegram webhook creates an unpublished draft immediately for a one-line devotional', async () => {
  const insertedRows: Array<{ table: unknown; value: any }> = [];
  const db = {
    insert(table: unknown) {
      return {
        values(value: any) {
          insertedRows.push({ table, value });
          return {
            onConflictDoNothing() {
              return {
                returning: async () => table === schema.telegramMessages ? [{ id: 12 }] : [{ id: 44 }],
              };
            },
          };
        },
      };
    },
    update() {
      return {
        set() {
          return {
            where: async () => undefined,
          };
        },
      };
    },
  };
  const service = new TelegramService(
    { getDb: () => db } as any,
    { get: () => undefined } as any,
  );

  const result = await service.handleWebhookUpdate({
    channel_post: {
      message_id: 20270102,
      chat: { id: -1001234567890, title: 'Daily Devotional' },
      date: 1798912800,
      text: 'A Heart That Trusts God',
    },
  });

  assert.deepEqual(result, { status: 'draft_created', messageId: 12, devotionalId: 44 });
  const devotional = insertedRows.find((row) => row.table === schema.devotionals)?.value;
  assert.equal(devotional.title, 'A Heart That Trusts God');
  assert.equal(devotional.body, 'A Heart That Trusts God');
  assert.equal(devotional.source, 'telegram');
  assert.equal(devotional.isPublished, false);
});
