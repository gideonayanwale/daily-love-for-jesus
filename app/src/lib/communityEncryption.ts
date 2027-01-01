import nacl from 'tweetnacl';
import { configureRandomSource, fromBase64, getDeviceIdentity, readChannelKey, saveChannelKey, toBase64, pinTrustedDevice } from './cryptoIdentity';

async function authHeaders():Promise<Record<string,string>>{
  const {getSupabaseAccessToken}=await import('./supabase');const token=await getSupabaseAccessToken();return token?{Authorization:`Bearer ${token}`} : {};
}
async function api<T>(path:string,init:RequestInit={}):Promise<T>{
  const response=await fetch(path,{...init,headers:{...(await authHeaders()),...(init.headers||{})}});
  const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error((data as {error?:string}).error||`Chat security request failed (${response.status})`);return data as T;
}
interface DeviceInfo{deviceId:string;publicKey:string;signingPublicKey:string;identitySignature:string}
interface ChannelState{deviceId:string;currentEpoch:number;epoch:number|null;needsRotation:boolean;devices:DeviceInfo[];envelope:null|{nonce:string;ciphertext:string;signature:string;senderDeviceId:string;senderPublicKey:string;senderSigningPublicKey:string;senderIdentitySignature:string}}
async function identity(){const id=await getDeviceIdentity();await api('/api/chat/encryption/devices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({deviceId:id.deviceId,publicKey:id.publicKey,signingPublicKey:id.signingPublicKey,identitySignature:id.identitySignature})});return id;}
async function channelState(type:string,id:string,deviceId:string,epoch?:number){const q=new URLSearchParams({deviceId});if(epoch)q.set('epoch',String(epoch));return api<ChannelState>(`/api/chat/encryption/channels/${encodeURIComponent(type)}/${encodeURIComponent(id)}?${q}`);}
async function openEnvelope(state:ChannelState,deviceSecretKey:Uint8Array,type:string,id:string,epoch:number,recipientDeviceId:string){
  const envelope=state.envelope;if(!envelope)throw new Error('This device has no channel key package. Ask an active member to rotate the channel key.');
  await pinTrustedDevice(envelope.senderDeviceId,envelope.senderPublicKey,envelope.senderSigningPublicKey,envelope.senderIdentitySignature);
  const transcript=`${type}:${id}:${epoch}:${envelope.senderDeviceId}:${recipientDeviceId}:${envelope.nonce}:${envelope.ciphertext}`;
  const signed=nacl.sign.detached.verify(new TextEncoder().encode(transcript),fromBase64(envelope.signature),fromBase64(envelope.senderSigningPublicKey));
  if(!signed)throw new Error('Channel key envelope signature is invalid.');
  const key=nacl.box.open(fromBase64(envelope.ciphertext),fromBase64(envelope.nonce),fromBase64(envelope.senderPublicKey),deviceSecretKey);
  if(!key||key.length!==32)throw new Error('Channel key package could not be authenticated.');return key;
}

export async function getChannelKey(type:string,id:string,epoch?:number):Promise<{key:Uint8Array;epoch:number}>{
  configureRandomSource();
  if(epoch){const cached=await readChannelKey(type,id,epoch);if(cached)return{key:cached,epoch};}
  const device=await identity();
  for(let attempt=0;attempt<3;attempt++){
    const state=await channelState(type,id,device.deviceId,epoch);
    await Promise.all(state.devices.map((peer)=>pinTrustedDevice(peer.deviceId,peer.publicKey,peer.signingPublicKey,peer.identitySignature)));
    if(epoch){if(!state.epoch)throw new Error(`Channel key version ${epoch} is not available to this device.`);const key=await openEnvelope(state,fromBase64(device.secretKey),type,id,epoch,device.deviceId);await saveChannelKey(type,id,epoch,key);return{key,epoch};}
    if(state.needsRotation||!state.currentEpoch){
      const key=nacl.randomBytes(nacl.secretbox.keyLength);
      const envelopes=state.devices.map(recipient=>{
        const nonce=nacl.randomBytes(nacl.box.nonceLength);
        const ciphertext=nacl.box(key,nonce,fromBase64(recipient.publicKey),fromBase64(device.secretKey));
        const nonceB64=toBase64(nonce);const ciphertextB64=toBase64(ciphertext);
        const transcript=`${type}:${id}:${state.currentEpoch+1}:${device.deviceId}:${recipient.deviceId}:${nonceB64}:${ciphertextB64}`;
        return{recipientDeviceId:recipient.deviceId,nonce:nonceB64,ciphertext:ciphertextB64,signature:toBase64(nacl.sign.detached(new TextEncoder().encode(transcript),fromBase64(device.signingSecretKey)))};
      });
      try{
        const result=await api<{epoch:number}>(`/api/chat/encryption/channels/${type}/${encodeURIComponent(id)}/rotate`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({deviceId:device.deviceId,expectedEpoch:state.currentEpoch,envelopes})});
        await saveChannelKey(type,id,result.epoch,key);return{key,epoch:result.epoch};
      }catch(error){if(attempt===2)throw error;}
      continue;
    }
    if(!state.epoch)throw new Error('Channel has no usable key.');
    const cached=await readChannelKey(type,id,state.epoch);if(cached)return{key:cached,epoch:state.epoch};
    const key=await openEnvelope(state,fromBase64(device.secretKey),type,id,state.epoch,device.deviceId);await saveChannelKey(type,id,state.epoch,key);return{key,epoch:state.epoch};
  }
  throw new Error('Unable to establish a secure channel key.');
}

export function encryptChatText(text:string,key:Uint8Array,epoch:number):string{
  configureRandomSource();const nonce=nacl.randomBytes(nacl.secretbox.nonceLength);
  const encrypted=nacl.secretbox(new TextEncoder().encode(text),nonce,key);
  return `e2ee:v2:${epoch}:${toBase64(nonce)}:${toBase64(encrypted)}`;
}
export async function reEncryptQueuedChatMessage<T extends { channelType: string; communityId?: string; groupId?: number; content: string; mediaUrl?: string; isEncrypted?: boolean }>(payload: T): Promise<T> {
  if (!payload.isEncrypted) return payload;
  const match = payload.content.match(/^e2ee:v2:(\d+):/);
  if (!match) return payload;
  const type = payload.channelType === 'community' ? 'community' : 'group';
  const channelId = type === 'community' ? payload.communityId : String(payload.groupId || '');
  if (!channelId) throw new Error('Queued encrypted message is missing its channel.');
  const oldEpoch = Number(match[1]);
  const oldChannel = await getChannelKey(type, channelId, oldEpoch);
  const plaintext = decryptChatText(payload.content, oldChannel.key, oldEpoch);
  const currentChannel = await getChannelKey(type, channelId);
  if (currentChannel.epoch === oldEpoch) return payload;
  let mediaUrl = payload.mediaUrl;
  if (mediaUrl) {
    const media = await downloadEncryptedChatMedia(mediaUrl, type, channelId);
    const file = new File([media.blob], media.fileName, { type: media.blob.type || 'application/octet-stream' });
    mediaUrl = await uploadEncryptedChatMedia(file, type, channelId, currentChannel.key, currentChannel.epoch);
  }
  return { ...payload, content: encryptChatText(plaintext, currentChannel.key, currentChannel.epoch), mediaUrl };
}

export function decryptChatText(payload:string,key:Uint8Array,expectedEpoch?:number):string{
  const match=payload.match(/^e2ee:v2:(\d+):([A-Za-z0-9+/]+={0,2}):([A-Za-z0-9+/]+={0,2})$/);
  if(!match)return payload;const epoch=Number(match[1]);
  if(expectedEpoch&&epoch!==expectedEpoch)throw new Error('Message key version mismatch.');
  const plain=nacl.secretbox.open(fromBase64(match[3]),fromBase64(match[2]),key);
  if(!plain)throw new Error('Encrypted message authentication failed.');return new TextDecoder().decode(plain);
}

export async function encryptChatFile(file:File,key:Uint8Array):Promise<Blob>{
  configureRandomSource();const nonce=nacl.randomBytes(nacl.secretbox.nonceLength);
  const encrypted=nacl.secretbox(new Uint8Array(await file.arrayBuffer()),nonce,key);
  const combined=new Uint8Array(nonce.length+encrypted.length);combined.set(nonce);combined.set(encrypted,nonce.length);
  return new Blob([combined],{type:'application/octet-stream'});
}
export async function decryptChatFile(url:string,key:Uint8Array,mimeType:string):Promise<Blob>{
  const response=await fetch(url);if(!response.ok)throw new Error('Unable to download encrypted attachment.');
  const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length<=nacl.secretbox.nonceLength)throw new Error('Encrypted attachment is incomplete.');
  const plain=nacl.secretbox.open(bytes.subarray(nacl.secretbox.nonceLength),bytes.subarray(0,nacl.secretbox.nonceLength),key);
  if(!plain)throw new Error('Attachment authentication failed.');const copy=new Uint8Array(plain.length);copy.set(plain);return new Blob([copy.buffer],{type:mimeType||'application/octet-stream'});
}
async function chatApi<T>(path:string,body?:unknown):Promise<T>{
  const {getSupabaseAccessToken}=await import('./supabase');const token=await getSupabaseAccessToken();
  const response=await fetch(path,{method:body?'POST':'GET',headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error((data as {error?:string}).error||'Chat media request failed');return data as T;
}

export async function uploadEncryptedChatMedia(file:File,type:string,channelId:string,key:Uint8Array,epoch:number):Promise<string>{const encrypted=await encryptChatFile(file,key);
  const device=await identity();
  const ticket=await chatApi<{ticketId:string;apiKey:string;timestamp:number;signature:string;publicId:string;uploadUrl:string}>('/api/chat/media/signature',{
    channelType:type,channelId,keyEpoch:epoch,deviceId:device.deviceId,fileName:file.name,fileSize:encrypted.size,mimeType:file.type||'application/octet-stream',
  });
  const form=new FormData();form.set('file',encrypted,`${ticket.ticketId}.enc`);form.set('public_id',ticket.publicId);form.set('type','authenticated');form.set('api_key',ticket.apiKey);form.set('timestamp',String(ticket.timestamp));form.set('signature',ticket.signature);
  const upload=await fetch(ticket.uploadUrl,{method:'POST',body:form});const result=await upload.json().catch(()=>({}));
  if(!upload.ok)throw new Error((result as {error?:{message?:string}}).error?.message||'Encrypted file upload failed.');
  await chatApi(`/api/chat/media/${ticket.ticketId}/complete`,{deviceId:device.deviceId,publicId:result.public_id,version:result.version,signature:result.signature,assetId:result.asset_id,bytes:result.bytes});
  return ticket.ticketId;
}
export async function downloadEncryptedChatMedia(mediaId:string,type:string,channelId:string):Promise<{blob:Blob;fileName:string}>{
  const device=await identity();
  const meta=await chatApi<{url:string;mimeType:string;fileName:string;keyEpoch:number}>(`/api/chat/media/${mediaId}?deviceId=${encodeURIComponent(device.deviceId)}`);
  const {key}=await getChannelKey(type,channelId,meta.keyEpoch);
  const blob=await decryptChatFile(meta.url,key,meta.mimeType);return{blob,fileName:meta.fileName};
}

export async function listChatDevices() {
  return chatApi<Array<{deviceId:string;publicKey:string;signingPublicKey:string;identitySignature:string;createdAt:string;revokedAt:string|null}>>('/api/chat/encryption/devices');
}
export async function revokeChatDevice(deviceId:string) {
  return chatApi<{success:boolean}>('/api/chat/encryption/devices/revoke',{deviceId});
}

export async function getDeviceFingerprint(signingPublicKey:string):Promise<string>{
  const decoded=fromBase64(signingPublicKey);const bytes=new Uint8Array(new ArrayBuffer(decoded.byteLength));bytes.set(decoded);const digest=await crypto.subtle.digest('SHA-256',bytes.buffer);
  return [...new Uint8Array(digest)].slice(0,16).map(v=>v.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{1,4}/g)?.join('-') || '';
}
