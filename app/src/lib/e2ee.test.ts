import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { decryptMessage, encryptMessage, isEncryptedMessage } from './e2ee';

describe('community message encryption', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { crypto: webcrypto });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('encrypts UTF-8 message text and decrypts it with the same channel key', async () => {
    const plaintext = 'Ẹ kú àárọ̀ — community message';
    const encrypted = await encryptMessage(plaintext, 'test-channel-key');

    expect(isEncryptedMessage(encrypted)).toBe(true);
    expect(encrypted).not.toContain(plaintext);
    await expect(decryptMessage(encrypted, 'test-channel-key')).resolves.toBe(plaintext);
  });

  it('does not create a Base64-only payload when Web Crypto is unavailable', async () => {
    vi.stubGlobal('window', { crypto: { subtle: undefined } });

    await expect(encryptMessage('must not be sent in plaintext', 'test-key'))
      .rejects.toThrow(/Secure encryption is unavailable/);
  });

  it('retains read compatibility for legacy Base64 payloads', async () => {
    const legacy = `e2ee:v1:raw:${btoa(unescape(encodeURIComponent('older message')))}`;

    await expect(decryptMessage(legacy, 'test-key')).resolves.toBe('older message');
  });

  it('does not treat an unencrypted string as encrypted content', async () => {
    await expect(decryptMessage('ordinary public channel text')).resolves.toBe('ordinary public channel text');
  });
});
