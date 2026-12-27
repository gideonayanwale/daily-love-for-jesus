import nacl from 'tweetnacl';
export interface DeviceIdentity { deviceId:string; publicKey:string; secretKey:string; signingPublicKey:string; signingSecretKey:string; identitySignature:string }
const DB_NAME='daily-love-chat-crypto-vault';
type Row={key:string;iv?:string;ciphertext?:string;value?:unknown};
function openVault():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{if(typeof indexedDB==='undefined')return reject(new Error('Encrypted device storage is unavailable.'));const r=indexedDB.open(DB_NAME,1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('vault'))r.result.createObjectStore('vault',{keyPath:'key'});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
export function toBase64(bytes:Uint8Array):string{let out='';for(let i=0;i<bytes.length;i+=0x8000)out+=String.fromCharCode(...bytes.subarray(i,Math.min(i+0x8000,bytes.length)));return btoa(out);}
export function fromBase64(value:string):Uint8Array{const raw=atob(value);return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function vaultKey(db:IDBDatabase):Promise<CryptoKey>{
  const candidate=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  return new Promise((resolve,reject)=>{const tx=db.transaction('vault','readwrite');const store=tx.objectStore('vault');const req=store.get('__wrapping-key');let key:CryptoKey=candidate;req.onsuccess=()=>{if(req.result?.value)key=req.result.value as CryptoKey;else store.put({key:'__wrapping-key',value:candidate});};tx.oncomplete=()=>resolve(key);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});
}
async function readVault<T>(key:string):Promise<T|undefined>{
  const db=await openVault();try{
    const row=await new Promise<Row|undefined>((resolve,reject)=>{const req=db.transaction('vault','readonly').objectStore('vault').get(key);req.onsuccess=()=>resolve(req.result as Row|undefined);req.onerror=()=>reject(req.error);});
    if(!row)return undefined;if(!row.iv||!row.ciphertext)return row.value as T|undefined;
    const wrapping=await vaultKey(db);const ivSource=new Uint8Array(new ArrayBuffer(12));ivSource.set(fromBase64(row.iv));const data=fromBase64(row.ciphertext);const dataSource=new Uint8Array(new ArrayBuffer(data.length));dataSource.set(data);const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:ivSource},wrapping,dataSource);return JSON.parse(new TextDecoder().decode(plain)) as T;
  }finally{db.close();}
}
async function writeVault(key:string,value:unknown):Promise<void>{
  const db=await openVault();try{
    const wrapping=await vaultKey(db);const iv=crypto.getRandomValues(new Uint8Array(12));
    const plain=new TextEncoder().encode(JSON.stringify(value));const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},wrapping,plain);
    await new Promise<void>((resolve,reject)=>{const tx=db.transaction('vault','readwrite');tx.objectStore('vault').put({key,iv:toBase64(iv),ciphertext:toBase64(new Uint8Array(cipher))});tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});
  }finally{db.close();}
}
export function configureRandomSource(){const c=globalThis.crypto;if(!c?.getRandomValues)throw new Error('A cryptographically secure random source is required.');nacl.setPRNG((target,length)=>c.getRandomValues(target.subarray(0,length)));}
export async function getDeviceIdentity():Promise<DeviceIdentity>{
  const saved=await readVault<DeviceIdentity>('device-identity-v3');if(saved)return saved;
  configureRandomSource();const pair=nacl.box.keyPair();const signing=nacl.sign.keyPair();
  const deviceId=crypto.randomUUID();const publicKey=toBase64(pair.publicKey);const signingPublicKey=toBase64(signing.publicKey);
  const identityPayload=new TextEncoder().encode(`${deviceId}:${publicKey}`);
  const identity={deviceId,publicKey,secretKey:toBase64(pair.secretKey),signingPublicKey,signingSecretKey:toBase64(signing.secretKey),identitySignature:toBase64(nacl.sign.detached(identityPayload,signing.secretKey))};
  await writeVault('device-identity-v3',identity);return identity;
}
export async function saveChannelKey(type:string,id:string,epoch:number,key:Uint8Array):Promise<void>{await writeVault(`channel:${type}:${id}:${epoch}`,toBase64(key));}
export async function readChannelKey(type:string,id:string,epoch:number):Promise<Uint8Array|undefined>{const value=await readVault<string>(`channel:${type}:${id}:${epoch}`);return value?fromBase64(value):undefined;}

export async function pinTrustedDevice(deviceId:string,publicKey:string,signingPublicKey:string,identitySignature:string):Promise<void>{
  const valid=nacl.sign.detached.verify(new TextEncoder().encode(`${deviceId}:${publicKey}`),fromBase64(identitySignature),fromBase64(signingPublicKey));
  if(!valid)throw new Error(`Device identity signature failed for ${deviceId.slice(0,8)}.`);
  const trustKey=`trusted-device-signing:${deviceId}`;const prior=await readVault<string>(trustKey);
  if(prior&&prior!==signingPublicKey)throw new Error(`The signing identity for device ${deviceId.slice(0,8)} changed. Verify the device fingerprint before continuing.`);
  if(!prior)await writeVault(trustKey,signingPublicKey);
}
