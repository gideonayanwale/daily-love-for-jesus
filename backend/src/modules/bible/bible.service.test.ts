import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { DatabaseService } from '../../database/database.service';
import { BibleService } from './bible.service';

function createService(db: unknown = { select: () => ({ from() { return this; }, where() { return this; }, limit: async () => [] }) }) {
  return new BibleService({ getContentDb: () => db } as unknown as DatabaseService);
}

test('invalid chapter parameters are rejected before calling the Bible provider', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => { fetchCalls += 1; return new Response('[]'); }) as typeof fetch;
  try {
    await assert.rejects(() => createService().getChapter('WEB', 1, 0), NotFoundException);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a provider 404 becomes a safe not-found response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch;
  try {
    await assert.rejects(() => createService().getChapter('WEB', 1, 1), NotFoundException);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('provider 5xx responses become a retryable service-unavailable response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('upstream error', { status: 503 })) as typeof fetch;
  try {
    await assert.rejects(() => createService().getChapter('WEB', 1, 1), ServiceUnavailableException);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chapter metadata failures do not fabricate fifty chapters', async () => {
  const db = {
    select: () => ({
      from() { return this; },
      where() { return this; },
      limit: async () => { throw new Error('database unavailable'); },
    }),
  };
  await assert.rejects(() => createService(db).getChapters(1), ServiceUnavailableException);
});
