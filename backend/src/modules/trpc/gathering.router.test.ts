import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, randomBytes } from 'node:crypto';
import { assertIdentityProtectionConfigured, encryptIdentity, identityIndex, isSameGatheringAuthor } from './gathering.router';

test('anonymous identity is encrypted with authenticated AES-256-GCM ciphertext', () => {
  const key = randomBytes(32);
  const accountId = 'supabase-user-123456';
  const encrypted = encryptIdentity(accountId, key);

  assert.notEqual(encrypted.userIdCiphertext, accountId);
  assert.equal(Buffer.from(encrypted.userIdIv, 'base64').length, 12);
  assert.equal(Buffer.from(encrypted.userIdAuthTag, 'base64').length, 16);

  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.userIdIv, 'base64'));
  decipher.setAuthTag(Buffer.from(encrypted.userIdAuthTag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encrypted.userIdCiphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
  assert.equal(plaintext, accountId);
});

test('identity lookup index is deterministic and does not expose account identifiers', () => {
  const key = randomBytes(32);
  const first = identityIndex('account-one', key);
  const repeat = identityIndex('account-one', key);
  const second = identityIndex('account-two', key);

  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, repeat);
  assert.notEqual(first, second);
  assert.equal(first.includes('account-one'), false);
});

test('media-signature gate fails closed until a valid identity encryption key is configured', () => {
  const previous = process.env.GATHERING_IDENTITY_ENCRYPTION_KEY;
  try {
    delete process.env.GATHERING_IDENTITY_ENCRYPTION_KEY;
    assert.throws(
      () => assertIdentityProtectionConfigured(),
      /identity encryption key is not configured correctly/i,
    );

    process.env.GATHERING_IDENTITY_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    assert.doesNotThrow(() => assertIdentityProtectionConfigured());
  } finally {
    if (previous === undefined) delete process.env.GATHERING_IDENTITY_ENCRYPTION_KEY;
    else process.env.GATHERING_IDENTITY_ENCRYPTION_KEY = previous;
  }
});


test('Gathering retry acknowledgements are bound to the existing anonymous author identity', () => {
  assert.equal(isSameGatheringAuthor('Member-ABC123', 'Member-ABC123'), true);
  assert.equal(isSameGatheringAuthor('Member-ABC123', 'Member-DEF456'), false);
  assert.equal(isSameGatheringAuthor('Member-ABC123', null), false);
  assert.equal(isSameGatheringAuthor(undefined, 'Member-ABC123'), false);
  assert.equal(isSameGatheringAuthor('', ''), false);
});
