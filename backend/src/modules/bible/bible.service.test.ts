import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BibleService, type VerseResult } from './bible.service';

test('compareVerse falls back to the provider when content DB acquisition fails', async () => {
  const databaseService = {
    getContentDb() {
      throw new Error('content database unavailable');
    },
  };
  const service = new BibleService(databaseService as never);
  const requested: string[] = [];

  service.getChapter = async (translation, bookNumber, chapter) => {
    requested.push(translation);
    return [{
      id: 1,
      bookNumber,
      chapter,
      verse: 1,
      text: 'In the beginning God created the heaven and the earth.',
    } satisfies VerseResult];
  };

  const result = await service.compareVerse(1, 1, 1, ['KJV']);

  assert.deepEqual(requested, ['KJV']);
  assert.equal(result.length, 1);
  assert.equal(result[0].translation, 'KJV');
  assert.equal(result[0].text, 'In the beginning God created the heaven and the earth.');
});
