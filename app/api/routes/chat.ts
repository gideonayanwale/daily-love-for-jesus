import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "../queries/connection";
import { getSupabaseServiceRoleClient } from "../lib/supabase";
type Database = Awaited<ReturnType<typeof getDb>>;
type CloudinaryBindings = { CLOUDINARY_CLOUD_NAME?: string; CLOUDINARY_API_KEY?: string; CLOUDINARY_API_SECRET?: string };
type KeyEnvelopeInput = { recipientDeviceId: string; nonce: string; ciphertext: string; signature: string };
import { authenticateRequestUser, AuthorizationError } from "../lib/rbac";
import { env } from "../lib/env";
import { isConfiguredSuperAdmin } from "../lib/super-admin-identity";
import { pseudonymizeChatSender } from "./chat-privacy";
import { canAttachUploadedChatMedia } from "./chat-media";
import { v2 as cloudinary } from "cloudinary";
import nacl from "tweetnacl";
import {
  communityMembers, groupMembers, groups, users, chatMessages,
  chatEncryptionDevices, chatChannelKeyVersions, chatChannelKeyEnvelopes, chatMediaUploads,
} from "@db/schema";

export const chatRestRouter = new Hono<{ Bindings: CloudinaryBindings }>();
type ChannelType = "community" | "group";
type Channel = { channelType: ChannelType; channelId: string };

async function requireChannelMember(db: Database, userId: string, type: string, rawId: string): Promise<Channel> {
  if (type === "group") {
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id < 1) throw new AuthorizationError("Invalid group ID", 400);
    const rows = await db.select({ id: groupMembers.id }).from(groupMembers).where(and(eq(groupMembers.groupId,id),eq(groupMembers.userId,userId),eq(groupMembers.status,"active"))).limit(1);
    if (!rows.length) throw new AuthorizationError("Active group membership is required",403);
    return { channelType: "group", channelId: String(id) };
  }
  if (type === "community") {
    const rows = await db.select({ id: communityMembers.id }).from(communityMembers).where(and(eq(communityMembers.communityId,rawId),eq(communityMembers.userId,userId),eq(communityMembers.status,"active"))).limit(1);
    if (!rows.length) throw new AuthorizationError("Active community membership is required",403);
    return { channelType: "community", channelId: rawId };
  }
  throw new AuthorizationError("Only group and community channels support encrypted chat",400);
}

async function isVerifiedPlatformModerator(userId: string): Promise<boolean> {
  const { data: profile, error } = await getSupabaseServiceRoleClient()
    .from("users")
    .select("id,email,role")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new AuthorizationError("Supabase account role could not be verified", 503);
  return Boolean(profile && (
    profile.role === "elevated_admin" ||
    profile.role === "superadmin" ||
    isConfiguredSuperAdmin({ id: profile.id, email: profile.email })
  ));
}

async function toPublicChatMessage<T extends { channelType: string; communityId?: string | null; groupId?: number | null; senderId: string; senderName?: string | null; senderAvatar?: string | null; senderRole?: string | null }>(message: T, viewerId: string) {
  const isOwnMessage = message.senderId === viewerId;
  if (message.channelType === "dm") return { ...message, isOwnMessage };
  const channelId = message.channelType === "community"
    ? String(message.communityId || "")
    : message.channelType === "group"
      ? String(message.groupId || "")
      : message.channelType;
  return {
    ...message,
    senderId: await pseudonymizeChatSender(env.appSecret || env.appId, message.channelType, channelId, message.senderId),
    senderName: isOwnMessage ? "You" : "Member",
    senderAvatar: null,
    senderRole: null,
    isOwnMessage,
  };
}

async function getChannelRoster(db: Database, channel: Channel) {
  const members = channel.channelType === "group"
    ? await db.select({ userId: groupMembers.userId }).from(groupMembers).where(and(eq(groupMembers.groupId,Number(channel.channelId)),eq(groupMembers.status,"active")))
    : await db.select({ userId: communityMembers.userId }).from(communityMembers).where(and(eq(communityMembers.communityId,channel.channelId),eq(communityMembers.status,"active")));
  const userIds = [...new Set(members.map((member) => member.userId))];
  if (!userIds.length) return [];
  return db.select({ id: chatEncryptionDevices.id, deviceId: chatEncryptionDevices.deviceId, userId: chatEncryptionDevices.userId, publicKey: chatEncryptionDevices.publicKey, signingPublicKey: chatEncryptionDevices.signingPublicKey, identitySignature: chatEncryptionDevices.identitySignature })
    .from(chatEncryptionDevices).where(and(inArray(chatEncryptionDevices.userId,userIds),isNull(chatEncryptionDevices.revokedAt)));
}

function safeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function decodeBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new AuthorizationError("Invalid base64 value",400);
  const raw = atob(value); return Uint8Array.from(raw, c => c.charCodeAt(0));
}

chatRestRouter.get("/chat/encryption/devices", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw); const db = await getDb();
    const devices = await db.select({ deviceId:chatEncryptionDevices.deviceId, publicKey:chatEncryptionDevices.publicKey, signingPublicKey:chatEncryptionDevices.signingPublicKey, identitySignature:chatEncryptionDevices.identitySignature, createdAt:chatEncryptionDevices.createdAt, updatedAt:chatEncryptionDevices.updatedAt, revokedAt:chatEncryptionDevices.revokedAt })
      .from(chatEncryptionDevices).where(eq(chatEncryptionDevices.userId,user.id)).orderBy(asc(chatEncryptionDevices.createdAt));
    return c.json(devices);
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({error:error.message},error.statusCode as ContentfulStatusCode);
    console.error('[chat] device list failed',error); return c.json({error:'Unable to load registered devices'},500);
  }
});

chatRestRouter.post("/chat/encryption/devices", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw); const body = await c.req.json();
    const deviceId = String(body.deviceId || ""); const publicKey = String(body.publicKey || "");
    const signingPublicKey = String(body.signingPublicKey || ""); const identitySignature = String(body.identitySignature || "");
    if (!/^[a-f0-9-]{24,64}$/i.test(deviceId) || decodeBase64(publicKey).length !== 32 || decodeBase64(signingPublicKey).length !== 32 || decodeBase64(identitySignature).length !== 64) return c.json({ error:"Invalid device identity" },400);
    const identityPayload = new TextEncoder().encode(`${deviceId}:${publicKey}`);
    if (!nacl.sign.detached.verify(identityPayload,decodeBase64(identitySignature),decodeBase64(signingPublicKey))) return c.json({error:"Device identity signature is invalid"},400);
    const db = await getDb();
    const rows = await db.select().from(chatEncryptionDevices).where(eq(chatEncryptionDevices.deviceId,deviceId)).limit(1);
    if (rows.length && rows[0].userId !== user.id) return c.json({ error:"Device identifier is already registered" },409);
    if (rows.length && (rows[0].publicKey !== publicKey || rows[0].signingPublicKey !== signingPublicKey || rows[0].identitySignature !== identitySignature)) return c.json({ error:"Device keys are immutable; register a new device ID" },409);
    if (rows.length) await db.update(chatEncryptionDevices).set({ updatedAt:new Date() }).where(eq(chatEncryptionDevices.id,rows[0].id));
    else await db.insert(chatEncryptionDevices).values({ userId:user.id, deviceId, publicKey, signingPublicKey, identitySignature });
    return c.json({ success:true, deviceId, publicKey },rows.length?200:201);
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error:error.message },error.statusCode as ContentfulStatusCode);
    console.error("[chat] device registration failed",error); return c.json({ error:"Device registration failed" },500);
  }
});

chatRestRouter.post("/chat/encryption/devices/revoke", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw); const body = await c.req.json(); const db = await getDb();
    const result = await db.update(chatEncryptionDevices).set({ revokedAt:new Date(), updatedAt:new Date() })
      .where(and(eq(chatEncryptionDevices.userId,user.id),eq(chatEncryptionDevices.deviceId,String(body.deviceId||"")),isNull(chatEncryptionDevices.revokedAt)))
      .returning({ deviceId:chatEncryptionDevices.deviceId });
    if (!result.length) return c.json({ error:"Device not found or already revoked" },404);
    return c.json({ success:true, deviceId:result[0].deviceId });
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error:error.message },error.statusCode as ContentfulStatusCode);
    console.error("[chat] device revocation failed",error); return c.json({ error:"Device revocation failed" },500);
  }
});

chatRestRouter.get("/chat/encryption/channels/:channelType/:channelId", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw); const db = await getDb();
    const channel = await requireChannelMember(db,user.id,c.req.param("channelType"),c.req.param("channelId"));
    const deviceId = c.req.query("deviceId") || "";
    const own = await db.select().from(chatEncryptionDevices).where(and(eq(chatEncryptionDevices.userId,user.id),eq(chatEncryptionDevices.deviceId,deviceId),isNull(chatEncryptionDevices.revokedAt))).limit(1);
    if (!own.length) return c.json({ error:"Register this device before requesting channel keys" },403);
    const roster = await getChannelRoster(db,channel);
    if (!roster.some((d: {id:number})=>d.id===own[0].id)) return c.json({ error:"This device is not in the active channel roster" },403);
    const keys = await db.select().from(chatChannelKeyVersions).where(and(eq(chatChannelKeyVersions.channelType,channel.channelType),eq(chatChannelKeyVersions.channelId,channel.channelId))).orderBy(desc(chatChannelKeyVersions.epoch));
    const latest = keys[0] || null; const requestedEpoch = Number(c.req.query("epoch"));
    const target = Number.isSafeInteger(requestedEpoch) && requestedEpoch>0 ? (keys.find((k: {epoch:number})=>k.epoch===requestedEpoch)||null) : latest;
    let envelope = null;
    if (target) {
      const rows = await db.select({ nonce:chatChannelKeyEnvelopes.nonce, ciphertext:chatChannelKeyEnvelopes.ciphertext, signature:chatChannelKeyEnvelopes.signature, senderDeviceId:chatEncryptionDevices.deviceId, senderPublicKey:chatEncryptionDevices.publicKey, senderSigningPublicKey:chatEncryptionDevices.signingPublicKey, senderIdentitySignature:chatEncryptionDevices.identitySignature })
        .from(chatChannelKeyEnvelopes).innerJoin(chatEncryptionDevices,eq(chatChannelKeyEnvelopes.senderDeviceId,chatEncryptionDevices.id))
        .where(and(eq(chatChannelKeyEnvelopes.keyVersionId,target.id),eq(chatChannelKeyEnvelopes.recipientDeviceId,own[0].id))).limit(1);
      envelope = rows[0] || null;
    }
    const packages = latest ? await db.select({ deviceId:chatEncryptionDevices.deviceId }).from(chatChannelKeyEnvelopes)
      .innerJoin(chatEncryptionDevices,eq(chatChannelKeyEnvelopes.recipientDeviceId,chatEncryptionDevices.id)).where(eq(chatChannelKeyEnvelopes.keyVersionId,latest.id)) : [];
    const expected = roster.map((d: {deviceId:string})=>d.deviceId).sort();
    const received = packages.map((d: {deviceId:string})=>d.deviceId).sort();
    const needsRotation = !latest || expected.length!==received.length || expected.some((v:string,i:number)=>v!==received[i]);
    return c.json({ channel, deviceId, currentEpoch:latest?.epoch??0, epoch:target?.epoch??null, needsRotation,
      devices:roster.map((d: {deviceId:string;publicKey:string;signingPublicKey:string;identitySignature:string})=>({deviceId:d.deviceId,publicKey:d.publicKey,signingPublicKey:d.signingPublicKey,identitySignature:d.identitySignature})), envelope });
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error:error.message },error.statusCode as ContentfulStatusCode);
    console.error("[chat] key lookup failed",error); return c.json({ error:"Channel key lookup failed" },500);
  }
});

chatRestRouter.post("/chat/encryption/channels/:channelType/:channelId/rotate", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw); const body = await c.req.json(); const db = await getDb();
    const channel = await requireChannelMember(db,user.id,c.req.param("channelType"),c.req.param("channelId"));
    const senderRows = await db.select().from(chatEncryptionDevices).where(and(eq(chatEncryptionDevices.userId,user.id),eq(chatEncryptionDevices.deviceId,String(body.deviceId||"")),isNull(chatEncryptionDevices.revokedAt))).limit(1);
    if (!senderRows.length) return c.json({ error:"Sender device is not registered" },403);
    const sender = senderRows[0];
    const senderIdentityPayload = new TextEncoder().encode(`${sender.deviceId}:${sender.publicKey}`);
    if (!nacl.sign.detached.verify(senderIdentityPayload,decodeBase64(sender.identitySignature),decodeBase64(sender.signingPublicKey))) return c.json({error:"Sender device identity is not valid"},403);
    const roster = await getChannelRoster(db,channel);
    const expectedIds = roster.map((d: {deviceId:string})=>d.deviceId).sort();
    const supplied: KeyEnvelopeInput[] = Array.isArray(body.envelopes) ? body.envelopes as KeyEnvelopeInput[] : [];
    const suppliedIds = supplied.map((envelope)=>String(envelope.recipientDeviceId||"")).sort();
    if (!expectedIds.length || expectedIds.length!==suppliedIds.length || expectedIds.some((v:string,i:number)=>v!==suppliedIds[i])) return c.json({ error:"A key envelope is required for every active member device" },400);
    for (const item of supplied) {
      if (decodeBase64(String(item.nonce||"")).length!==24 || decodeBase64(String(item.ciphertext||"")).length!==48 || decodeBase64(String(item.signature||"")).length!==64) return c.json({ error:"Invalid encrypted channel-key envelope" },400);
    }
    const expectedEpoch = Number(body.expectedEpoch);
    if (!Number.isSafeInteger(expectedEpoch) || expectedEpoch<0) return c.json({ error:"Invalid expected key epoch" },400);
    const result = await db.transaction(async (tx) => {
      const latestRows = await tx.select().from(chatChannelKeyVersions).where(and(eq(chatChannelKeyVersions.channelType,channel.channelType),eq(chatChannelKeyVersions.channelId,channel.channelId))).orderBy(desc(chatChannelKeyVersions.epoch)).limit(1);
      const latestEpoch = latestRows[0]?.epoch || 0;
      if (latestEpoch!==expectedEpoch) throw new Error("KEY_EPOCH_CONFLICT");
      const [version] = await tx.insert(chatChannelKeyVersions).values({ channelType:channel.channelType, channelId:channel.channelId, epoch:latestEpoch+1, createdByDeviceId:senderRows[0].id }).returning({ id:chatChannelKeyVersions.id, epoch:chatChannelKeyVersions.epoch });
      const byDevice = new Map(roster.map((device) => [device.deviceId, device] as const));
      for (const envelope of supplied) {
        const recipientDeviceId=String(envelope.recipientDeviceId); const nonce=String(envelope.nonce); const ciphertext=String(envelope.ciphertext);
        const transcript=`${channel.channelType}:${channel.channelId}:${version.epoch}:${sender.deviceId}:${recipientDeviceId}:${nonce}:${ciphertext}`;
        if (!nacl.sign.detached.verify(new TextEncoder().encode(transcript),decodeBase64(String(envelope.signature)),decodeBase64(sender.signingPublicKey))) throw new Error("INVALID_ENVELOPE_SIGNATURE");
      }
      await tx.insert(chatChannelKeyEnvelopes).values(supplied.map((envelope) => {
        const recipient = byDevice.get(String(envelope.recipientDeviceId));
        if (!recipient) throw new Error("INVALID_ENVELOPE_RECIPIENT");
        return {
          keyVersionId:version.id, recipientDeviceId:recipient.id,
          senderDeviceId:senderRows[0].id, nonce:envelope.nonce, ciphertext:envelope.ciphertext, signature:envelope.signature,
        };
      }));
      return version;
    });
    return c.json({ success:true, epoch:result.epoch });
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error:error.message },error.statusCode as ContentfulStatusCode);
    if (error instanceof Error && error.message==="KEY_EPOCH_CONFLICT") return c.json({ error:"The channel key changed concurrently. Refresh the channel state." },409);
    if (error instanceof Error && error.message==="INVALID_ENVELOPE_SIGNATURE") return c.json({error:"Channel key envelope signature is invalid"},403);
    console.error("[chat] key rotation failed",error); return c.json({ error:"Channel key rotation failed" },500);
  }
});

function cloudinaryCredentials(c: Context<{ Bindings: CloudinaryBindings }>) {
  const runtime = c.env || {};
  return {
    cloudName:runtime.CLOUDINARY_CLOUD_NAME||process.env.CLOUDINARY_CLOUD_NAME||env.cloudinaryCloudName,
    apiKey:runtime.CLOUDINARY_API_KEY||process.env.CLOUDINARY_API_KEY||env.cloudinaryApiKey,
    apiSecret:runtime.CLOUDINARY_API_SECRET||process.env.CLOUDINARY_API_SECRET||env.cloudinaryApiSecret,
  };
}
function configureCloudinary(v:{cloudName:string;apiKey:string;apiSecret:string}) {
  cloudinary.config({cloud_name:v.cloudName,api_key:v.apiKey,api_secret:v.apiSecret,secure:true});
}
const MAX_CHAT_MEDIA_BYTES=20*1024*1024+40;
const ALLOWED_MEDIA_TYPES=/^(image\/(jpeg|png|webp|gif)|audio\/(mpeg|mp4|ogg|wav|webm|aac|x-wav)|video\/(mp4|webm)|application\/pdf)$/i;

chatRestRouter.post("/chat/media/signature",async(c)=>{
  try {
    const user=await authenticateRequestUser(c.req.raw); const body=await c.req.json(); const db=await getDb();
    const channel=await requireChannelMember(db,user.id,String(body.channelType||""),String(body.channelId||""));
    const callerDeviceId=String(body.deviceId||"");
    const callerDevice=await db.select().from(chatEncryptionDevices).where(and(eq(chatEncryptionDevices.userId,user.id),eq(chatEncryptionDevices.deviceId,callerDeviceId),isNull(chatEncryptionDevices.revokedAt))).limit(1);
    if(!callerDevice.length) return c.json({error:"Register this device before uploading encrypted media"},403);
    const callerRoster=await getChannelRoster(db,channel);
    if(!callerRoster.some((d:{id:number})=>d.id===callerDevice[0].id)) return c.json({error:"This device is not an active channel member"},403);
    const size=Number(body.fileSize); const mimeType=String(body.mimeType||"");
    if(!Number.isSafeInteger(size)||size<1||size>MAX_CHAT_MEDIA_BYTES||!ALLOWED_MEDIA_TYPES.test(mimeType)) return c.json({error:"Unsupported file type or size. Maximum file size is 20 MB."},400);
    const epoch=Number(body.keyEpoch);
    const latest=await db.select().from(chatChannelKeyVersions).where(and(eq(chatChannelKeyVersions.channelType,channel.channelType),eq(chatChannelKeyVersions.channelId,channel.channelId))).orderBy(desc(chatChannelKeyVersions.epoch)).limit(1);
    if(!latest.length||latest[0].epoch!==epoch) return c.json({error:"Channel key rotation is required before uploading media"},409);
    const roster=await getChannelRoster(db,channel);
    const packages=await db.select({deviceId:chatEncryptionDevices.deviceId}).from(chatChannelKeyEnvelopes).innerJoin(chatEncryptionDevices,eq(chatChannelKeyEnvelopes.recipientDeviceId,chatEncryptionDevices.id)).where(eq(chatChannelKeyEnvelopes.keyVersionId,latest[0].id));
    const ids=roster.map((d:{deviceId:string})=>d.deviceId).sort(); const packaged=packages.map((d:{deviceId:string})=>d.deviceId).sort();
    if(ids.length!==packaged.length||ids.some((v:string,i:number)=>v!==packaged[i])) return c.json({error:"Channel key rotation is required before uploading media"},409);
    const credentials=cloudinaryCredentials(c);
    if(!credentials.cloudName||!credentials.apiKey||!credentials.apiSecret) return c.json({error:"Cloudinary is not configured on this deployment"},503);
    const ticketId=crypto.randomUUID(); const publicId=`daily-love-chat/${channel.channelType}/${channel.channelId}/${ticketId}.enc`;
    const timestamp=Math.floor(Date.now()/1000); const signedParams={public_id:publicId,timestamp,type:"authenticated"};
    configureCloudinary(credentials);
    const signature=cloudinary.utils.api_sign_request(signedParams,credentials.apiSecret);
    const fileName = Array.from(String(body.fileName || "attachment"))
      .filter((character) => character !== "/" && character !== "\\" && character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
      .join("").slice(0, 255);
    await db.insert(chatMediaUploads).values({id:ticketId,uploaderId:user.id,channelType:channel.channelType,channelId:channel.channelId,keyEpoch:epoch,publicId,originalFileName:fileName,mimeType,fileSize:size,status:"pending",expiresAt:new Date(Date.now()+60*60*1000)});
    return c.json({ticketId,cloudName:credentials.cloudName,apiKey:credentials.apiKey,timestamp,signature,publicId,resourceType:"raw",deliveryType:"authenticated",uploadUrl:`https://api.cloudinary.com/v1_1/${credentials.cloudName}/raw/upload`,maxBytes:MAX_CHAT_MEDIA_BYTES});
  } catch(error) {
    if(error instanceof AuthorizationError) return c.json({error:error.message},error.statusCode as ContentfulStatusCode);
    console.error("[chat] media signature failed",error); return c.json({error:"Media upload could not be authorized"},500);
  }
});

chatRestRouter.post("/chat/media/:id/complete",async(c)=>{
  try{
    const user=await authenticateRequestUser(c.req.raw); const body=await c.req.json(); const db=await getDb();
    const rows=await db.select().from(chatMediaUploads).where(and(eq(chatMediaUploads.id,c.req.param("id")),eq(chatMediaUploads.uploaderId,user.id))).limit(1);
    const ticket=rows[0]; if(!ticket||ticket.status!=="pending"||ticket.expiresAt.getTime()<Date.now()) return c.json({error:"Upload ticket is missing or expired"},404);
    const channel=await requireChannelMember(db,user.id,ticket.channelType,ticket.channelId);
    const deviceId=String(body.deviceId||"");
    const deviceRows=await db.select().from(chatEncryptionDevices).where(and(eq(chatEncryptionDevices.userId,user.id),eq(chatEncryptionDevices.deviceId,deviceId),isNull(chatEncryptionDevices.revokedAt))).limit(1);
    if(!deviceRows.length) return c.json({error:"This upload device is not registered or has been revoked"},403);
    const roster=await getChannelRoster(db,channel);
    if(!roster.some((d:{id:number})=>d.id===deviceRows[0].id)) return c.json({error:"This device is no longer an active channel member"},403);
    await assertCurrentChannelEpoch(db,channel,ticket.keyEpoch);
    const publicId=String(body.publicId||""); const version=String(body.version||""); const signature=String(body.signature||""); const bytes=Number(body.bytes||0);
    if(publicId!==ticket.publicId||!/^\d+$/.test(version)||bytes!==ticket.fileSize) return c.json({error:"Uploaded asset does not match its authorization ticket"},400);
    const credentials=cloudinaryCredentials(c); if(!credentials.apiSecret) return c.json({error:"Cloudinary is not configured"},503);
    configureCloudinary(credentials);
    const expected=cloudinary.utils.api_sign_request({public_id:publicId,version:Number(version)},credentials.apiSecret);
    if(!safeEqual(expected,signature)) return c.json({error:"Cloudinary upload signature verification failed"},403);
    const updated=await db.update(chatMediaUploads).set({status:"uploaded",cloudinaryAssetId:String(body.assetId||""),cloudinaryVersion:version,uploadedAt:new Date()})
      .where(and(eq(chatMediaUploads.id,ticket.id),eq(chatMediaUploads.status,"pending"),eq(chatMediaUploads.uploaderId,user.id))).returning({id:chatMediaUploads.id});
    if(!updated.length) return c.json({error:"Upload ticket has already been completed or expired"},409);
    return c.json({success:true,mediaId:ticket.id,channel,epoch:ticket.keyEpoch});
  }catch(error){
    if(error instanceof AuthorizationError) return c.json({error:error.message},error.statusCode as ContentfulStatusCode);
    console.error("[chat] media completion failed",error); return c.json({error:"Unable to verify media upload"},500);
  }
});

chatRestRouter.get("/chat/media/:id",async(c)=>{
  try{
    const user=await authenticateRequestUser(c.req.raw); const db=await getDb();
    const rows=await db.select().from(chatMediaUploads).where(eq(chatMediaUploads.id,c.req.param("id"))).limit(1);
    const media=rows[0]; if(!media||!media.uploadedAt||(!media.attachedAt&&media.uploaderId!==user.id)) return c.json({error:"Media not found"},404);
    const channel = await requireChannelMember(db,user.id,media.channelType,media.channelId);
    const deviceId = c.req.query("deviceId") || "";
    const activeDevice = await db.select().from(chatEncryptionDevices).where(and(eq(chatEncryptionDevices.userId,user.id),eq(chatEncryptionDevices.deviceId,deviceId),isNull(chatEncryptionDevices.revokedAt))).limit(1);
    if (!activeDevice.length) return c.json({error:"This device is not registered or has been revoked"},403);
    const roster = await getChannelRoster(db,channel);
    if (!roster.some((device:{id:number})=>device.id===activeDevice[0].id)) return c.json({error:"This device is no longer an active channel member"},403);
    const credentials=cloudinaryCredentials(c); if(!credentials.apiSecret||!credentials.cloudName||!credentials.apiKey) return c.json({error:"Cloudinary is not configured"},503);
    configureCloudinary(credentials);
    const expiresAt=Math.floor(Date.now()/1000)+90;
    const url=cloudinary.utils.private_download_url(media.publicId,"enc",{resource_type:"raw",type:"authenticated",expires_at:expiresAt});
    return c.json({id:media.id,url,expiresAt,mimeType:media.mimeType,fileName:media.originalFileName,keyEpoch:media.keyEpoch,fileSize:media.fileSize});
  }catch(error){
    if(error instanceof AuthorizationError) return c.json({error:error.message},error.statusCode as ContentfulStatusCode);
    console.error("[chat] media fetch failed",error); return c.json({error:"Unable to fetch encrypted media"},500);
  }
});

async function assertCurrentChannelEpoch(db:Database,channel:Channel,epoch:number){
  const rows=await db.select().from(chatChannelKeyVersions).where(and(eq(chatChannelKeyVersions.channelType,channel.channelType),eq(chatChannelKeyVersions.channelId,channel.channelId))).orderBy(desc(chatChannelKeyVersions.epoch)).limit(1);
  const latest=rows[0]; if(!latest||latest.epoch!==epoch) throw new AuthorizationError("Refresh the channel key before sending",409);
  const roster=await getChannelRoster(db,channel);
  const envelopes=await db.select({deviceId:chatEncryptionDevices.deviceId}).from(chatChannelKeyEnvelopes).innerJoin(chatEncryptionDevices,eq(chatChannelKeyEnvelopes.recipientDeviceId,chatEncryptionDevices.id)).where(eq(chatChannelKeyEnvelopes.keyVersionId,latest.id));
  const expected=roster.map((d:{deviceId:string})=>d.deviceId).sort(); const delivered=envelopes.map((d:{deviceId:string})=>d.deviceId).sort();
  if(!expected.length||expected.length!==delivered.length||expected.some((id:string,i:number)=>id!==delivered[i])) throw new AuthorizationError("Channel key rotation is required",409);
  return latest;
}

chatRestRouter.post("/chat/messages",async(c)=>{
  try{
    const user=await authenticateRequestUser(c.req.raw); const body=await c.req.json(); const db=await getDb();
    const type=String(body.channelType||""); if(!["community","group","general","leadership","dm"].includes(type)) return c.json({error:"Unsupported channel type"},400);
    const content=String(body.content||""); if(content.length>12000) return c.json({error:"Message is too long"},413);
    let channel:Channel|undefined; let communityId:string|null=null; let groupId:number|null=null; let epoch=0;
    if(type==="community"||type==="group"){
      channel=await requireChannelMember(db,user.id,type,type==="group"?String(body.groupId||""):String(body.communityId||""));
      if (channel.channelType === "group") {
        const groupRows = await db.select({ onlyAdminsCanPost: groups.onlyAdminsCanPost })
          .from(groups).where(eq(groups.id, Number(channel.channelId))).limit(1);
        if (groupRows[0]?.onlyAdminsCanPost) {
          const memberships = await db.select({ role: groupMembers.role })
            .from(groupMembers)
            .where(and(eq(groupMembers.groupId, Number(channel.channelId)), eq(groupMembers.userId, user.id), eq(groupMembers.status, "active")))
            .limit(1);
          const role = String(memberships[0]?.role || "").toLowerCase();
          const isGroupAdmin = ["teacher", "assistant_teacher", "moderator", "admin"].includes(role);
          if (!isGroupAdmin && !(await isVerifiedPlatformModerator(user.id))) {
            return c.json({ error: "Only group administrators can post in this group" }, 403);
          }
        }
      }
      const match=content.match(/^e2ee:v2:(\d+):([A-Za-z0-9+/]+={0,2}):([A-Za-z0-9+/]+={0,2})$/);
      if(!match||decodeBase64(match[2]).length!==24||decodeBase64(match[3]).length<16) return c.json({error:"Encrypted message required. Refresh your channel encryption setup."},400);
      epoch=Number(match[1]); await assertCurrentChannelEpoch(db,channel,epoch);
      if(type==="community") communityId=channel.channelId; else groupId=Number(channel.channelId);
    }
    if(type==="general"||type==="leadership"){
      if (!(await isVerifiedPlatformModerator(user.id))) return c.json({error:"Administrator posting is restricted"},403);
    }
    if (Boolean(body.isAnnouncement) && channel) {
      let channelModerator = await isVerifiedPlatformModerator(user.id);
      if (!channelModerator && channel.channelType === "group") {
        const memberships = await db.select({ role: groupMembers.role }).from(groupMembers).where(and(eq(groupMembers.groupId, Number(channel.channelId)), eq(groupMembers.userId, user.id), eq(groupMembers.status, "active"))).limit(1);
        channelModerator = memberships.length > 0 && ["teacher", "assistant_teacher", "moderator", "admin"].includes(String(memberships[0].role).toLowerCase());
      }
      if (!channelModerator && channel.channelType === "community") {
        const memberships = await db.select({ role: communityMembers.role }).from(communityMembers).where(and(eq(communityMembers.communityId, channel.channelId), eq(communityMembers.userId, user.id), eq(communityMembers.status, "active"))).limit(1);
        channelModerator = memberships.length > 0 && ["community_owner", "community_admin", "community_moderator", "owner", "admin", "moderator"].includes(String(memberships[0].role).toLowerCase());
      }
      if (!channelModerator) return c.json({error:"Only channel administrators can send announcements"},403);
    }
    const mediaId=String(body.mediaUrl||"");
    if(mediaId){
      if(!channel||!/^[0-9a-f-]{36}$/i.test(mediaId)) return c.json({error:"Encrypted channel media must use an upload ticket"},400);
      const rows=await db.select().from(chatMediaUploads).where(eq(chatMediaUploads.id,mediaId)).limit(1); const media=rows[0];
      if(!canAttachUploadedChatMedia(media,channel.channelType,channel.channelId,user.id,epoch)) return c.json({error:"Media upload is not available or has already been attached"},400);
      if(media.uploaderId!==user.id) return c.json({error:"Only the uploader may attach this file"},403);
    }
    let receiverId:string|null=null;
    if(type==="dm"){
      receiverId=String(body.receiverId||"");
      if(!/^[0-9a-f-]{36}$/i.test(receiverId)||receiverId===user.id) return c.json({error:"A valid recipient is required"},400);
      const recipient=await db.select({id:users.id}).from(users).where(eq(users.id,receiverId)).limit(1);
      if(!recipient.length) return c.json({error:"Recipient not found"},404);
    }
    const inserted = await db.transaction(async (tx) => {
      if (channel) {
        await requireChannelMember(tx,user.id,channel.channelType,channel.channelId);
        await assertCurrentChannelEpoch(tx,channel,epoch);
      }
      if (mediaId) {
        const attached = await tx.update(chatMediaUploads).set({status:"attached",attachedAt:new Date()})
          .where(and(eq(chatMediaUploads.id,mediaId),eq(chatMediaUploads.uploaderId,user.id),eq(chatMediaUploads.status,"uploaded")))
          .returning({id:chatMediaUploads.id});
        if (!attached.length) throw new Error("MEDIA_TICKET_CONFLICT");
      }
      const [message] = await tx.insert(chatMessages).values({channelType:type,communityId,groupId,senderId:user.id,receiverId,content:content.trim(),mediaUrl:mediaId||null,isEncrypted:Boolean(channel),isAnnouncement:Boolean(body.isAnnouncement)||type==="general",expiresAt:channel?new Date(Date.now()+7*24*60*60*1000):null}).returning();
      return message;
    });
    return c.json({success:true,message:await toPublicChatMessage(inserted,user.id)},201);
  }catch(error){
    if(error instanceof AuthorizationError) return c.json({error:error.message},error.statusCode as ContentfulStatusCode);
    if(error instanceof Error && error.message==="MEDIA_TICKET_CONFLICT") return c.json({error:"Media ticket was already attached or is no longer valid"},409);
    console.error("[chat] message send failed",error); return c.json({error:"Message could not be sent"},500);
  }
});

chatRestRouter.get("/chat/messages",async(c)=>{
  try{
    const user=await authenticateRequestUser(c.req.raw); const db=await getDb(); const type=String(c.req.query("channelType")||"");
    if(!["community","group","general","leadership","dm"].includes(type)) return c.json({error:"Unsupported channel type"},400);
    let condition=and(eq(chatMessages.channelType,type),eq(chatMessages.isDeleted,false),or(isNull(chatMessages.expiresAt),sql`${chatMessages.expiresAt} > NOW()`,eq(chatMessages.isPinned,true),eq(chatMessages.isKept,true)));
    if(type==="community"||type==="group"){
      const channel=await requireChannelMember(db,user.id,type,type==="group"?(c.req.query("groupId")||""):(c.req.query("communityId")||""));
      condition=and(condition,type==="group"?eq(chatMessages.groupId,Number(channel.channelId)):eq(chatMessages.communityId,channel.channelId));
    }else if(type==="dm"){
      const receiverId=c.req.query("receiverId")||"";
      if(!/^[0-9a-f-]{36}$/i.test(receiverId)||receiverId===user.id) return c.json({error:"A valid DM recipient is required"},400);
      condition=and(condition,or(and(eq(chatMessages.senderId,user.id),eq(chatMessages.receiverId,receiverId)),and(eq(chatMessages.senderId,receiverId),eq(chatMessages.receiverId,user.id))));
    }else if(type==="leadership"){
      if (!(await isVerifiedPlatformModerator(user.id))) return c.json({error:"Leadership access is restricted"},403);
    }
    const limit=Math.min(Math.max(Number(c.req.query("limit"))||50,1),100);
    const messages=await db.select({id:chatMessages.id,channelType:chatMessages.channelType,communityId:chatMessages.communityId,groupId:chatMessages.groupId,senderId:chatMessages.senderId,receiverId:chatMessages.receiverId,content:chatMessages.content,mediaUrl:chatMessages.mediaUrl,isEncrypted:chatMessages.isEncrypted,isPinned:chatMessages.isPinned,isKept:chatMessages.isKept,isAnnouncement:chatMessages.isAnnouncement,expiresAt:chatMessages.expiresAt,createdAt:chatMessages.createdAt,senderName:users.name,senderAvatar:users.avatar,senderRole:users.role})
      .from(chatMessages).innerJoin(users,eq(chatMessages.senderId,users.id)).where(condition).orderBy(desc(chatMessages.createdAt),desc(chatMessages.id)).limit(limit);
    messages.reverse();
    return c.json(await Promise.all(messages.map((message) => toPublicChatMessage(message,user.id))));
  }catch(error){
    if(error instanceof AuthorizationError) return c.json({error:error.message},error.statusCode as ContentfulStatusCode);
    console.error("[chat] message list failed",error); return c.json({error:"Messages could not be loaded"},500);
  }
});

chatRestRouter.post("/chat/messages/:id/moderate", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw); const db = await getDb();
    const messageId = Number(c.req.param("id")); const body = await c.req.json();
    const action = String(body.action || "");
    if (!Number.isSafeInteger(messageId) || messageId < 1 || !["pin","unpin","delete","keep","unkeep"].includes(action)) return c.json({error:"Invalid moderation request"},400);
    const rows = await db.select().from(chatMessages).where(eq(chatMessages.id,messageId)).limit(1);
    const message = rows[0]; if (!message) return c.json({error:"Message not found"},404);
    let elevated = false;
    if (message.channelType === "group" && message.groupId) {
      elevated = await isVerifiedPlatformModerator(user.id);
      const members = await db.select({role:groupMembers.role}).from(groupMembers).where(and(eq(groupMembers.groupId,message.groupId),eq(groupMembers.userId,user.id),eq(groupMembers.status,"active"))).limit(1);
      if (!members.length && !elevated) return c.json({error:"Active group membership is required"},403);
      elevated = elevated || (members.length > 0 && ["teacher","assistant_teacher","moderator","admin"].includes(String(members[0].role).toLowerCase()));
    } else if (message.channelType === "community" && message.communityId) {
      elevated = await isVerifiedPlatformModerator(user.id);
      const members = await db.select({role:communityMembers.role}).from(communityMembers).where(and(eq(communityMembers.communityId,message.communityId),eq(communityMembers.userId,user.id),eq(communityMembers.status,"active"))).limit(1);
      if (!members.length && !elevated) return c.json({error:"Active community membership is required"},403);
      elevated = elevated || (members.length > 0 && ["community_owner","community_admin","community_moderator","owner","admin","moderator"].includes(String(members[0].role).toLowerCase()));
    } else {
      elevated = await isVerifiedPlatformModerator(user.id);
    }
    const ownMessageAction = message.senderId === user.id && ["delete", "keep", "unkeep"].includes(action);
    if (!elevated && !ownMessageAction) return c.json({error:"You do not have permission to moderate this message"},403);
    const values: Record<string,boolean> = {};
    if (action === "pin") values.isPinned = true;
    if (action === "unpin") values.isPinned = false;
    if (action === "delete") values.isDeleted = true;
    if (action === "keep") values.isKept = true;
    if (action === "unkeep") values.isKept = false;
    const [updated] = await db.update(chatMessages).set({...values,updatedAt:new Date()}).where(eq(chatMessages.id,messageId)).returning({id:chatMessages.id,isPinned:chatMessages.isPinned,isKept:chatMessages.isKept,isDeleted:chatMessages.isDeleted});
    return c.json({success:true,message:updated});
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({error:error.message},error.statusCode as ContentfulStatusCode);
    console.error("[chat] message moderation failed",error); return c.json({error:"Message moderation failed"},500);
  }
});
