/**
 * Client-side encryption helpers for mobile community chat.
 * New writes fail closed unless a cryptographically secure Web Crypto
 * implementation is available. Legacy Base64 payloads remain readable only.
 */

const E2EE_PREFIX = 'e2ee:v1:';
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
  let result = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    result += B64_CHARS[b0 >> 2];
    result += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    result += i + 1 < len ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    result += i + 2 < len ? B64_CHARS[b2 & 63] : '=';
  }
  return result;
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, '');
  const len = clean.length;
  const bytes: number[] = [];
  for (let i = 0; i < len; i += 4) {
    const e0 = B64_CHARS.indexOf(clean[i]);
    const e1 = B64_CHARS.indexOf(clean[i + 1]);
    const e2 = B64_CHARS.indexOf(clean[i + 2]);
    const e3 = B64_CHARS.indexOf(clean[i + 3]);
    bytes.push((e0 << 2) | (e1 >> 4));
    if (e2 !== -1) bytes.push(((e1 & 15) << 4) | (e2 >> 2));
    if (e3 !== -1) bytes.push(((e2 & 3) << 6) | e3);
  }
  const result = new Uint8Array(new ArrayBuffer(bytes.length));
  result.set(bytes);
  return result;
}

export function isEncryptedMessage(content: string): boolean {
  return typeof content === 'string' && content.startsWith(E2EE_PREFIX);
}

async function deriveKey(secretKey: string): Promise<CryptoKey> {
  const cryptoObj = globalThis.crypto;
  const enc = new TextEncoder();
  const keyMaterial = await cryptoObj.subtle.importKey(
    'raw',
    enc.encode(secretKey || 'daily-love-for-jesus-e2ee-shared-salt'),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );

  return cryptoObj.subtle.deriveKey(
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

/**
 * Encrypts a message with AES-GCM. No Math.random or Base64 fallback is used
 * for keys, IVs, or new message payloads.
 */
export async function encryptMessage(
  plainText: string,
  passphrase: string = 'community-default-key',
): Promise<string> {
  if (!plainText) return '';

  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.subtle || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Secure encryption is unavailable on this device. Update the app before sending encrypted messages.');
  }

  const key = await deriveKey(passphrase);
  const iv = cryptoObj.getRandomValues(new Uint8Array(12));
  const ciphertext = await cryptoObj.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plainText),
  );

  return `${E2EE_PREFIX}${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptMessage(
  encryptedPayload: string,
  passphrase: string = 'community-default-key',
): Promise<string> {
  if (!encryptedPayload) return '';
  if (!isEncryptedMessage(encryptedPayload)) return encryptedPayload;

  const payload = encryptedPayload.substring(E2EE_PREFIX.length);
  if (payload.startsWith('raw:')) {
    try {
      return new TextDecoder().decode(base64ToBytes(payload.substring(4)));
    } catch {
      return encryptedPayload;
    }
  }

  const parts = payload.split(':');
  if (parts.length !== 2) return encryptedPayload;

  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.subtle) return '🔒 [Encrypted Message]';

  try {
    const [ivB64, ctB64] = parts;
    const key = await deriveKey(passphrase);
    const iv = base64ToBytes(ivB64);
    const ciphertext = base64ToBytes(ctB64);
    const decrypted = await cryptoObj.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext,
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return '🔒 [Encrypted Message]';
  }
}
