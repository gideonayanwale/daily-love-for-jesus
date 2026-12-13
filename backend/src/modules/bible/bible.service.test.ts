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
test('DaBible Yorùbá chapter requests are proxied and parsed server-side', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrl = String(input);
    return new Response('1 Ní ìbẹ̀rẹ̀ Ọlọ́run dá ọ̀run àti ayé.\\n2 Ayé sì wà láìní ìrísí.', { status: 200 });
  }) as typeof fetch;
  const db = {
    select: () => ({
      from() { return this; },
      where() { return this; },
      limit: async () => [{ name: 'Genesis', chapters: 50 }],
    }),
  };
  try {
    const verses = await createService(db).getDaBibleYorubaChapter(1, 1);
    assert.match(requestedUrl, /developers\\.dabible\\.com\\/bible\\/Genesis\\/Genesis_001\\.txt$/);
    assert.equal(verses.length, 2);
    assert.equal(verses[0].translation, 'DABIBLE_YO');
    assert.equal(verses[1].verse, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('DaBible missing chapters return a not-found response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch;
  const db = {
    select: () => ({
      from() { return this; },
      where() { return this; },
      limit: async () => [{ name: 'Genesis', chapters: 50 }],
    }),
  };
  try {
    await assert.rejects(() => createService(db).getDaBibleYorubaChapter(1, 1), NotFoundException);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
