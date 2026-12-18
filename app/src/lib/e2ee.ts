/**
 * Client-side encryption helpers for community chat.
 *
 * New writes fail closed when Web Crypto is unavailable. The legacy "raw"
 * decoder remains only so older messages can still be read; it is not used
 * to create new messages because Base64 is encoding, not encryption.
 */

const E2EE_PREFIX = 'e2ee:v1:';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Derives the existing shared-channel key. This is retained for wire
 * compatibility; channel-key distribution/rotation is a separate security
 * requirement and a public group ID must not be treated as a secret.
 */
async function deriveKey(secretKey: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(secretKey || 'daily-love-for-jesus-e2ee-shared-salt'),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );

  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode('daily-love-salt-2026'),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function isEncryptedMessage(content: string): boolean {
  return typeof content === 'string' && content.startsWith(E2EE_PREFIX);
}

/**
 * Encrypts a message with AES-GCM. Never silently downgrades to Base64.
 */
export async function encryptMessage(
  plainText: string,
  passphrase: string = 'community-default-key',
): Promise<string> {
  if (!plainText) return '';
  if (
    typeof window === 'undefined' ||
    !window.crypto?.subtle ||
    typeof window.crypto.getRandomValues !== 'function'
  ) {
    throw new Error('Secure encryption is unavailable in this browser. Update the browser or use a secure connection before sending this message.');
  }

  const key = await deriveKey(passphrase);
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plainText),
  );

  return `${E2EE_PREFIX}${arrayBufferToBase64(iv.buffer)}:${arrayBufferToBase64(ciphertext)}`;
}

/**
 * Decrypts AES-GCM messages and retains read-only compatibility with legacy
 * Base64 payloads that were incorrectly labelled as encrypted.
 */
export async function decryptMessage(
  encryptedPayload: string,
  passphrase: string = 'community-default-key',
): Promise<string> {
  if (!encryptedPayload) return '';
  if (!isEncryptedMessage(encryptedPayload)) return encryptedPayload;

  const payload = encryptedPayload.substring(E2EE_PREFIX.length);

  // Legacy compatibility only. New messages are never written in this form.
  if (payload.startsWith('raw:')) {
    try {
      return decodeURIComponent(escape(atob(payload.substring(4))));
    } catch {
      return encryptedPayload;
    }
  }

  const parts = payload.split(':');
  if (parts.length !== 2) return encryptedPayload;

  if (
    typeof window === 'undefined' ||
    !window.crypto?.subtle
  ) {
    return '🔒 [Encrypted Message]';
  }

  try {
    const [ivB64, ctB64] = parts;
    const key = await deriveKey(passphrase);
    const iv = new Uint8Array(base64ToArrayBuffer(ivB64));
    const ciphertext = base64ToArrayBuffer(ctB64);
    const decrypted = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext,
    );
    return new TextDecoder().decode(decrypted);
  } catch (err) {
    console.warn('[E2EE] Decryption error:', err);
    return '🔒 [Encrypted Message]';
  }
}
