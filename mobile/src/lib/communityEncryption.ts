import nacl from 'tweetnacl';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system';
import { getMobileAuthToken } from './supabase';
import { recordMobileActivity } from './activitySync';
import { decryptMessage as decryptLegacyMessage, isEncryptedMessage } from './e2ee';

const CHAT_API = (process.env.EXPO_PUBLIC_CHAT_API_URL || process.env.EXPO_PUBLIC_APP_URL || 'https://daily-love-for-jesus-beryl.vercel.app').replace(/\/$/, '');
export interface SecureChannelKey { key: Uint8Array; epoch: number }
interface DeviceIdentity { deviceId: string; publicKey: string; secretKey: string; signingPublicKey:string; signingSecretKey:string; identitySignature:string }
interface DeviceInfo { deviceId: string; publicKey: string; signingPublicKey:string; identitySignature:string }
interface ChannelState { currentEpoch: number; epoch: number | null; needsRotation: boolean; devices: DeviceInfo[]; envelope: null | { nonce: string; ciphertext: string; signature:string; senderDeviceId:string; senderPublicKey: string; senderSigningPublicKey:string; senderIdentitySignature:string } }

function randomBytes(length: number): Uint8Array {
  const bytes = Crypto.getRandomBytes(length);
  return new Uint8Array(bytes);
}
function configureRandom() { nacl.setPRNG((target, length) => target.set(randomBytes(length))); }
function encode(bytes: Uint8Array): string {
  let raw = ''; for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  return btoa(raw);
}
function decode(value: string): Uint8Array { const raw = atob(value); return Uint8Array.from(raw, c => c.charCodeAt(0)); }
async function api<T>(path: string, body?: unknown, accessToken?: string): Promise<T> {
  const token = accessToken ?? await getMobileAuthToken();
  const response = await fetch(`${CHAT_API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || `Secure chat API failed (${response.status})`);
  return data as T;
}

async function getDeviceIdentity(): Promise<DeviceIdentity> {
  let raw = await SecureStore.getItemAsync('dlfj.chat.device.v3');
  if (!raw) {
    configureRandom();
    const pair = nacl.box.keyPair(); const signing = nacl.sign.keyPair();
    const deviceId = Crypto.randomUUID(); const publicKey = encode(pair.publicKey); const signingPublicKey = encode(signing.publicKey);
    const identitySignature = encode(nacl.sign.detached(new TextEncoder().encode(`${deviceId}:${publicKey}`), signing.secretKey));
    raw = JSON.stringify({ deviceId, publicKey, secretKey: encode(pair.secretKey), signingPublicKey, signingSecretKey: encode(signing.secretKey), identitySignature });
    await SecureStore.setItemAsync('dlfj.chat.device.v3', raw, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  }
  const identity = JSON.parse(raw) as DeviceIdentity;
  await api('/api/chat/encryption/devices', { deviceId: identity.deviceId, publicKey: identity.publicKey, signingPublicKey: identity.signingPublicKey, identitySignature: identity.identitySignature });
  return identity;
}
async function pinTrustedDevice(deviceId:string,publicKey:string,signingPublicKey:string,identitySignature:string):Promise<void>{
  const valid=nacl.sign.detached.verify(new TextEncoder().encode(`${deviceId}:${publicKey}`),decode(identitySignature),decode(signingPublicKey));
  if(!valid)throw new Error(`Device identity signature failed for ${deviceId.slice(0,8)}.`);
  const key=`dlfj.chat.trust.${deviceId}`;const previous=await SecureStore.getItemAsync(key);
  if(previous&&previous!==signingPublicKey)throw new Error(`The signing identity for device ${deviceId.slice(0,8)} changed. Verify its fingerprint before continuing.`);
  if(!previous)await SecureStore.setItemAsync(key,signingPublicKey,{keychainAccessible:SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY});
}

function channelKeyName(type: string, id: string, epoch: number) {
  return `dlfj.chat.key.${type}.${encodeURIComponent(id)}.${epoch}`;
}
async function readCachedKey(type: string, id: string, epoch: number): Promise<Uint8Array | undefined> {
  const value = await SecureStore.getItemAsync(channelKeyName(type, id, epoch)); return value ? decode(value) : undefined;
}
async function cacheKey(type: string, id: string, epoch: number, key: Uint8Array) {
  await SecureStore.setItemAsync(channelKeyName(type, id, epoch), encode(key), { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
}

export async function getSecureChannelKey(type: 'community' | 'group', id: string, requestedEpoch?: number): Promise<SecureChannelKey> {
  configureRandom();
  if (requestedEpoch) {
    const cached = await readCachedKey(type, id, requestedEpoch); if (cached) return { key: cached, epoch: requestedEpoch };
  }
  const device = await getDeviceIdentity();
  for (let attempt = 0; attempt < 3; attempt++) {
    const suffix = requestedEpoch ? `&epoch=${requestedEpoch}` : '';
    const state = await api<ChannelState>(`/api/chat/encryption/channels/${type}/${encodeURIComponent(id)}?deviceId=${encodeURIComponent(device.deviceId)}${suffix}`);
    await Promise.all(state.devices.map((peer)=>pinTrustedDevice(peer.deviceId,peer.publicKey,peer.signingPublicKey,peer.identitySignature)));
    if (requestedEpoch) {
      if (!state.epoch || !state.envelope) throw new Error(`This device does not have channel key version ${requestedEpoch}.`);
      await pinTrustedDevice(state.envelope.senderDeviceId, state.envelope.senderPublicKey, state.envelope.senderSigningPublicKey, state.envelope.senderIdentitySignature);
      const transcript = `${type}:${id}:${requestedEpoch}:${state.envelope.senderDeviceId}:${device.deviceId}:${state.envelope.nonce}:${state.envelope.ciphertext}`;
      if (!nacl.sign.detached.verify(new TextEncoder().encode(transcript), decode(state.envelope.signature), decode(state.envelope.senderSigningPublicKey))) throw new Error('Channel key envelope signature is invalid.');
      const key = nacl.box.open(decode(state.envelope.ciphertext), decode(state.envelope.nonce), decode(state.envelope.senderPublicKey), decode(device.secretKey));
      if (!key || key.length !== nacl.secretbox.keyLength) throw new Error('Channel key package authentication failed.');
      await cacheKey(type, id, requestedEpoch, key); return { key, epoch: requestedEpoch };
    }
    if (state.needsRotation || !state.currentEpoch) {
      const key = randomBytes(nacl.secretbox.keyLength);
      const envelopes = state.devices.map((recipient) => {
        const nonce = randomBytes(nacl.box.nonceLength);
        const ciphertext = nacl.box(key, nonce, decode(recipient.publicKey), decode(device.secretKey));
        const nonceB64=encode(nonce); const ciphertextB64=encode(ciphertext);
        const transcript=`${type}:${id}:${state.currentEpoch+1}:${device.deviceId}:${recipient.deviceId}:${nonceB64}:${ciphertextB64}`;
        return { recipientDeviceId: recipient.deviceId, nonce: nonceB64, ciphertext: ciphertextB64, signature: encode(nacl.sign.detached(new TextEncoder().encode(transcript),decode(device.signingSecretKey))) };
      });
      try {
        const result = await api<{ epoch: number }>(`/api/chat/encryption/channels/${type}/${encodeURIComponent(id)}/rotate`, { deviceId: device.deviceId, expectedEpoch: state.currentEpoch, envelopes });
        await cacheKey(type, id, result.epoch, key); return { key, epoch: result.epoch };
      } catch (error) { if (attempt === 2) throw error; }
      continue;
    }
    if (!state.epoch || !state.envelope) throw new Error('A channel key must be distributed to this device first.');
    const cached = await readCachedKey(type, id, state.epoch); if (cached) return { key: cached, epoch: state.epoch };
    await pinTrustedDevice(state.envelope.senderDeviceId, state.envelope.senderPublicKey, state.envelope.senderSigningPublicKey, state.envelope.senderIdentitySignature);
    const transcript = `${type}:${id}:${state.epoch}:${state.envelope.senderDeviceId}:${device.deviceId}:${state.envelope.nonce}:${state.envelope.ciphertext}`;
    if (!nacl.sign.detached.verify(new TextEncoder().encode(transcript), decode(state.envelope.signature), decode(state.envelope.senderSigningPublicKey))) throw new Error('Channel key envelope signature is invalid.');
    const key = nacl.box.open(decode(state.envelope.ciphertext), decode(state.envelope.nonce), decode(state.envelope.senderPublicKey), decode(device.secretKey));
    if (!key || key.length !== nacl.secretbox.keyLength) throw new Error('Channel key package authentication failed.');
    await cacheKey(type, id, state.epoch, key); return { key, epoch: state.epoch };
  }
  throw new Error('Unable to establish secure channel encryption.');
}

export function encryptSecureText(text: string, key: Uint8Array, epoch: number): string {
  configureRandom(); const nonce = randomBytes(nacl.secretbox.nonceLength);
  const encrypted = nacl.secretbox(new TextEncoder().encode(text), nonce, key);
  return `e2ee:v2:${epoch}:${encode(nonce)}:${encode(encrypted)}`;
}
export function decryptSecureText(payload: string, key: Uint8Array, epoch: number): string {
  const match = payload.match(/^e2ee:v2:(\d+):([A-Za-z0-9+/]+={0,2}):([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new Error('Unsupported encrypted chat message format.');
  if (Number(match[1]) !== epoch) throw new Error('Encrypted message key epoch mismatch.');
  const plain = nacl.secretbox.open(decode(match[3]), decode(match[2]), key);
  if (!plain) throw new Error('Encrypted message authentication failed.');
  return new TextDecoder().decode(plain);
}

export async function reEncryptQueuedSecureChatMessage<T extends { channelType: string; communityId?: string; groupId?: number; content: string; mediaUrl?: string; isEncrypted?: boolean }>(payload: T): Promise<T> {
  if (!payload.isEncrypted) return payload;
  const match = payload.content.match(/^e2ee:v2:(\d+):/);
  if (!match) return payload;
  const type = payload.channelType === 'community' ? 'community' : 'group';
  const channelId = type === 'community' ? payload.communityId : String(payload.groupId || '');
  if (!channelId) throw new Error('Queued encrypted message is missing its channel.');
  const oldEpoch = Number(match[1]);
  const oldChannel = await getSecureChannelKey(type, channelId, oldEpoch);
  const plaintext = decryptSecureText(payload.content, oldChannel.key, oldEpoch);
  const currentChannel = await getSecureChannelKey(type, channelId);
  if (currentChannel.epoch === oldEpoch) return payload;
  let mediaUrl = payload.mediaUrl;
  if (mediaUrl) {
    const media = await downloadSecureChatMedia(mediaUrl, channelId);
    try {
      mediaUrl = await uploadSecureChatMedia(channelId, media.uri, media.fileName, media.mimeType, currentChannel.key, currentChannel.epoch);
    } finally {
      await FileSystem.deleteAsync(media.uri, { idempotent: true }).catch(() => undefined);
    }
  }
  return { ...payload, content: encryptSecureText(plaintext, currentChannel.key, currentChannel.epoch), mediaUrl };
}

export async function decryptSecureChatArchiveMessages<T extends { content: string; isEncrypted?: boolean }>(
  messages: T[],
  channelType: 'group' | 'community',
  channelId: string | number,
): Promise<Array<T & { decryptedContent: string }>> {
  const id = String(channelId);
  const keyRequests = new Map<number, Promise<SecureChannelKey>>();
  return Promise.all(messages.map(async (message) => {
    const match = message.content.match(/^e2ee:v2:(\d+):/);
    if (match) {
      try {
        const epoch = Number(match[1]);
        let request = keyRequests.get(epoch);
        if (!request) {
          request = getSecureChannelKey(channelType, id, epoch);
          keyRequests.set(epoch, request);
        }
        const channel = await request;
        return { ...message, decryptedContent: decryptSecureText(message.content, channel.key, epoch) };
      } catch {
        return { ...message, decryptedContent: '🔒 [Encrypted Message]' };
      }
    }
    if (message.isEncrypted && isEncryptedMessage(message.content)) {
      try {
        return { ...message, decryptedContent: await decryptLegacyMessage(message.content, id) };
      } catch {
        return { ...message, decryptedContent: '🔒 [Encrypted Message]' };
      }
    }
    return { ...message, decryptedContent: message.isEncrypted ? '🔒 [Encrypted Message]' : message.content };
  }));
}

export async function sendSecureChatMessage(channelType: 'group' | 'community', channelId: string | number, text: string, mediaUrl?: string) {
  const channel = await getSecureChannelKey(channelType, String(channelId));
  const content = encryptSecureText(text, channel.key, channel.epoch);
  return api<{ success: boolean; message: unknown }>('/api/chat/messages', { channelType, ...(channelType === 'group' ? { groupId: Number(channelId) } : { communityId: String(channelId) }), content, mediaUrl, isEncrypted: true });
}
export async function listSecureChatMessages(channelType: 'group' | 'community', channelId: string | number) {
  const option = channelType === 'group' ? `groupId=${encodeURIComponent(String(channelId))}` : `communityId=${encodeURIComponent(String(channelId))}`;
  const messages = await api<Array<{ id: number; content: string; isEncrypted?: boolean; [key: string]: unknown }>>(`/api/chat/messages?channelType=${channelType}&${option}`);
  const channelKeyRequests = new Map<number, Promise<SecureChannelKey>>();
  return Promise.all(messages.map(async (message) => {
    const match = message.content.match(/^e2ee:v2:(\d+):/);
    if (!match) {
      if (message.isEncrypted && isEncryptedMessage(message.content)) {
        try {
          return { ...message, decryptedContent: await decryptLegacyMessage(message.content, String(channelId)) };
        } catch {
          return { ...message, decryptedContent: '🔒 [Encrypted Message]' };
        }
      }
      return { ...message, decryptedContent: message.isEncrypted ? '🔒 [Encrypted Message]' : message.content };
    }
    try {
      const epoch = Number(match[1]);
      let keyRequest = channelKeyRequests.get(epoch);
      if (!keyRequest) {
        keyRequest = getSecureChannelKey(channelType, String(channelId), epoch);
        channelKeyRequests.set(epoch, keyRequest);
      }
      const channel = await keyRequest;
      return { ...message, decryptedContent: decryptSecureText(message.content, channel.key, epoch) };
    } catch { return { ...message, decryptedContent: '🔒 [Encrypted Message]' }; }
  }));
}

export async function uploadSecureChatMedia(channelId: string | number, uri: string, fileName: string, mimeType: string, key: Uint8Array, epoch: number): Promise<string> {
  const plainBase64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const plain = decode(plainBase64); configureRandom();
  const nonce = randomBytes(nacl.secretbox.nonceLength);
  const cipher = nacl.secretbox(plain, nonce, key);
  const combined = new Uint8Array(nonce.length + cipher.length); combined.set(nonce); combined.set(cipher, nonce.length);
  const encryptedUri = `${FileSystem.cacheDirectory}chat-${Crypto.randomUUID()}.enc`;
  await FileSystem.writeAsStringAsync(encryptedUri, encode(combined), { encoding: FileSystem.EncodingType.Base64 });
  const device = await getDeviceIdentity();
  const ticket = await api<{ ticketId: string; uploadUrl: string; apiKey: string; timestamp: number; signature: string; publicId: string }>('/api/chat/media/signature', {
    channelType: 'group', channelId: String(channelId), keyEpoch: epoch, deviceId: device.deviceId,
    fileName, mimeType, fileSize: combined.length,
  });
  try {
    const uploaded = await FileSystem.uploadAsync(ticket.uploadUrl, encryptedUri, {
      httpMethod: 'POST', uploadType: FileSystem.FileSystemUploadType.MULTIPART, fieldName: 'file',
      mimeType: 'application/octet-stream',
      parameters: { public_id: ticket.publicId, type: 'authenticated', api_key: ticket.apiKey, timestamp: String(ticket.timestamp), signature: ticket.signature },
    });
    const result = JSON.parse(uploaded.body) as { public_id: string; version: number; signature: string; asset_id: string; bytes: number; error?: { message?: string } };
    if (uploaded.status < 200 || uploaded.status >= 300) throw new Error(result.error?.message || 'Encrypted media upload failed.');
    await api(`/api/chat/media/${ticket.ticketId}/complete`, { deviceId: device.deviceId, publicId: result.public_id, version: result.version, signature: result.signature, assetId: result.asset_id, bytes: result.bytes });
    return ticket.ticketId;
  } finally { await FileSystem.deleteAsync(encryptedUri, { idempotent: true }).catch(() => undefined); }
}

export async function downloadSecureChatMedia(mediaId: string, channelId: string | number): Promise<{ uri: string; fileName: string; mimeType: string }> {
  const device = await getDeviceIdentity();
  const meta = await api<{ url: string; fileName: string; mimeType: string; keyEpoch: number }>(`/api/chat/media/${mediaId}?deviceId=${encodeURIComponent(device.deviceId)}`);
  const channel = await getSecureChannelKey('group', String(channelId), meta.keyEpoch);
  const response = await fetch(meta.url); if (!response.ok) throw new Error('Encrypted media download failed.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length <= nacl.secretbox.nonceLength) throw new Error('Encrypted media is incomplete.');
  const plain = nacl.secretbox.open(bytes.subarray(nacl.secretbox.nonceLength), bytes.subarray(0, nacl.secretbox.nonceLength), channel.key);
  if (!plain) throw new Error('Attachment authentication failed.');
  const uri = `${FileSystem.cacheDirectory}chat-decrypted-${Crypto.randomUUID()}`;
  await FileSystem.writeAsStringAsync(uri, encode(plain), { encoding: FileSystem.EncodingType.Base64 });
  return { uri, fileName: meta.fileName, mimeType: meta.mimeType };
}

export async function postSecureChatMessage(
  channelId: string | number,
  encryptedContent: string,
  mediaUrl?: string,
  clientMessageId?: string,
  accessToken?: string,
) {
  const result = await api<{ success: boolean; message: unknown }>('/api/chat/messages', {
    channelType: 'group',
    groupId: Number(channelId),
    content: encryptedContent,
    mediaUrl,
    isEncrypted: true,
    clientMessageId,
  }, accessToken);
  if (!accessToken) {
    void recordMobileActivity('chat.message_sent', {
      channelType: 'group',
      groupId: Number(channelId),
      encrypted: true,
    }).catch(() => undefined);
  }
  return result;
}

export async function listSecureChatDevices() {
  return api<Array<{deviceId:string;publicKey:string;signingPublicKey:string;identitySignature:string;createdAt:string;revokedAt:string|null}>>('/api/chat/encryption/devices');
}
export async function revokeSecureChatDevice(deviceId:string) {
  return api<{success:boolean}>('/api/chat/encryption/devices/revoke',{deviceId});
}
export async function getCurrentSecureDeviceId() {
  return (await getDeviceIdentity()).deviceId;
}

export async function getSecureDeviceFingerprint(signingPublicKey:string):Promise<string>{
  const digest=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,signingPublicKey);
  return digest.slice(0,32).toUpperCase().match(/.{1,4}/g)?.join('-') || '';
}
