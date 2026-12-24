import { describe, expect, it, beforeEach } from 'vitest';
import nacl from 'tweetnacl';
import { configureRandomSource, fromBase64, toBase64 } from './cryptoIdentity';
import { decryptChatText, encryptChatText } from './communityEncryption';

describe('community E2EE v2 payloads', () => {
  beforeEach(() => configureRandomSource());
  it('encrypts UTF-8 text with a channel key and records its epoch', () => {
    const key=nacl.randomBytes(32);const input='Ẹ kú àárọ̀ — private group note';
    const payload=encryptChatText(input,key,12);
    expect(payload.startsWith('e2ee:v2:12:')).toBe(true);
    expect(payload).not.toContain(input);
    expect(decryptChatText(payload,key,12)).toBe(input);
  });
  it('rejects a wrong key and a mismatched key epoch', () => {
    const key=nacl.randomBytes(32);const payload=encryptChatText('secret',key,3);
    expect(()=>decryptChatText(payload,nacl.randomBytes(32),3)).toThrow(/authentication/);
    expect(()=>decryptChatText(payload,key,4)).toThrow(/version mismatch/);
  });
  it('authenticates device identities and signed channel-key envelopes', () => {
    const box = nacl.box.keyPair();
    const signing = nacl.sign.keyPair();
    const recipient = nacl.box.keyPair();
    const deviceId = 'device-identity-test-0001';
    const publicKey = toBase64(box.publicKey);
    const identityPayload = new TextEncoder().encode(`${deviceId}:${publicKey}`);
    const identitySignature = nacl.sign.detached(identityPayload, signing.secretKey);
    expect(nacl.sign.detached.verify(identityPayload, identitySignature, signing.publicKey)).toBe(true);

    const channelType = 'group'; const channelId = '42'; const epoch = 9;
    const recipientDeviceId = 'recipient-device-0001';
    const channelKey = nacl.randomBytes(32); const nonce = nacl.randomBytes(24);
    const ciphertext = nacl.box(channelKey, nonce, recipient.publicKey, box.secretKey);
    const nonceB64 = toBase64(nonce); const cipherB64 = toBase64(ciphertext);
    const transcript = `${channelType}:${channelId}:${epoch}:${deviceId}:${recipientDeviceId}:${nonceB64}:${cipherB64}`;
    const signature = nacl.sign.detached(new TextEncoder().encode(transcript), signing.secretKey);
    expect(nacl.sign.detached.verify(new TextEncoder().encode(transcript), signature, signing.publicKey)).toBe(true);
    expect(nacl.sign.detached.verify(new TextEncoder().encode(transcript.replace(channelId, '43')), signature, signing.publicKey)).toBe(false);
    expect(nacl.box.open(ciphertext, nonce, box.publicKey, recipient.secretKey)).toEqual(channelKey);
  });

  it('wraps a random channel key to a recipient device public key', () => {
    const sender=nacl.box.keyPair();const recipient=nacl.box.keyPair();
    const channelKey=nacl.randomBytes(32);const nonce=nacl.randomBytes(24);
    const envelope=nacl.box(channelKey,nonce,recipient.publicKey,sender.secretKey);
    const opened=nacl.box.open(envelope,nonce,sender.publicKey,recipient.secretKey);
    expect(opened).toEqual(channelKey);
    expect(fromBase64(toBase64(channelKey))).toEqual(channelKey);
  });
});
