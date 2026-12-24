import { createHash } from "node:crypto";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import { createRouter, adminQuery } from "./middleware";
import { env } from "./lib/env";
import { logMediaUpload } from "./queries/media";

type CloudinaryConfig = {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
};

function getCloudinaryConfig(): CloudinaryConfig | null {
  let cloudName = env.cloudinaryCloudName.trim();
  let apiKey = env.cloudinaryApiKey.trim();
  let apiSecret = env.cloudinaryApiSecret.trim();

  // Vercel/Cloudinary may provide one CLOUDINARY_URL instead of three values.
  if ((!cloudName || !apiKey || !apiSecret) && env.cloudinaryUrl) {
    try {
      const configuredUrl = new URL(env.cloudinaryUrl);
      if (configuredUrl.protocol === "cloudinary:") {
        cloudName ||= configuredUrl.hostname;
        apiKey ||= decodeURIComponent(configuredUrl.username);
        apiSecret ||= decodeURIComponent(configuredUrl.password);
      }
    } catch {
      // Invalid fallback URL is treated as an unconfigured integration.
    }
  }

  return cloudName && apiKey && apiSecret ? { cloudName, apiKey, apiSecret } : null;
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) throw new Error("Media file exceeds the 15 MB limit.");
    return new Uint8Array(buffer);
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("Media file exceeds the 15 MB limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export const mediaRouter = createRouter({
  /**
   * Generate a signed Cloudinary upload URL.
   * The client uses the returned uploadUrl + fields to upload directly to Cloudinary.
   */
  uploadUrl: adminQuery
    .input(
      z.object({
        fileName: z.string().max(500),
        mimeType: z.string().max(100),
        folder: z.string().min(1).max(100).regex(/^[a-zA-Z0-9/_-]+$/).refine((value) => !value.includes(".."), "Invalid folder path").default("devotionals"),
      })
    )
    .mutation(async ({ input }) => {
      const { folder } = input;
      const cloudinary = getCloudinaryConfig();
      if (!cloudinary) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Cloudinary is not connected to this deployment." });
      }
      const timestamp = Math.floor(Date.now() / 1000);
      const publicId = nanoid(12);

      // Build the string to sign (params sorted alphabetically)
      const paramsToSign = `folder=${folder}&public_id=${publicId}&timestamp=${timestamp}`;
      // Cloudinary upload signatures are SHA-1 of the sorted parameters
      // concatenated with the API secret (not an HMAC-SHA1 digest).
      const signature = createHash("sha1")
        .update(paramsToSign + cloudinary.apiSecret)
        .digest("hex");

      return {
        uploadUrl: `https://api.cloudinary.com/v1_1/${cloudinary.cloudName}/auto/upload`,
        fields: {
          api_key: cloudinary.apiKey,
          timestamp,
          public_id: publicId,
          folder,
          signature,
        },
      };
    }),

  /**
   * List assets in the connected Cloudinary product environment.
   * Audio files are Cloudinary "video" resources; filter by known audio formats.
   * Credentials remain server-side and are never returned to the client.
   */
  listCloudinaryAssets: adminQuery
    .input(
      z.object({
        resourceType: z.enum(["image", "video", "raw"]).default("video"),
        mediaKind: z.enum(["all", "audio", "video"]).default("all"),
        prefix: z.string().max(200).regex(/^[a-zA-Z0-9/_-]*$/).refine((value) => !value.includes(".."), "Invalid asset prefix").optional(),
        nextCursor: z.string().max(2000).optional(),
        maxResults: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ input }) => {
      const cloudinary = getCloudinaryConfig();
      if (!cloudinary) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Cloudinary is not connected to this deployment. Authorize the Cloudinary connection in Vercel first.",
        });
      }

      const endpoint = new URL(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudinary.cloudName)}/resources/${input.resourceType}/upload`,
      );
      endpoint.searchParams.set("max_results", String(input.maxResults));
      endpoint.searchParams.set("direction", "desc");
      endpoint.searchParams.set("tags", "true");
      if (input.prefix) endpoint.searchParams.set("prefix", input.prefix);
      if (input.nextCursor) endpoint.searchParams.set("next_cursor", input.nextCursor);

      const authorization = Buffer
        .from(`${cloudinary.apiKey}:${cloudinary.apiSecret}`)
        .toString("base64");

      try {
        const response = await fetch(endpoint, {
          method: "GET",
          headers: {
            Authorization: `Basic ${authorization}`,
            Accept: "application/json",
          },
          cache: "no-store",
        });

        if (response.status === 401 || response.status === 403) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Cloudinary rejected the configured credentials or their asset-listing permissions.",
          });
        }
        if (!response.ok) {
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message: `Cloudinary asset listing failed (HTTP ${response.status}).`,
          });
        }

        const payload = await response.json() as {
          resources?: Array<{
            asset_id?: string;
            public_id?: string;
            display_name?: string;
            resource_type?: string;
            format?: string;
            bytes?: number;
            created_at?: string;
            secure_url?: string;
            folder?: string;
            tags?: string[];
            duration?: number;
            original_filename?: string;
          }>;
          next_cursor?: string;
          total_count?: number;
        };

        const audioFormats = new Set([
          "aac", "aif", "aiff", "flac", "m4a", "m4b", "mp3", "oga", "ogg", "opus", "wav", "wma",
        ]);
        const assets = (payload.resources ?? [])
          .filter((asset) => {
            if (input.resourceType !== "video" || input.mediaKind === "all") return true;
            const isAudio = audioFormats.has((asset.format ?? "").toLowerCase());
            return input.mediaKind === "audio" ? isAudio : !isAudio;
          })
          .map((asset) => ({
            assetId: asset.asset_id ?? null,
            publicId: asset.public_id ?? "",
            displayName: asset.display_name ?? asset.original_filename ?? asset.public_id ?? "Untitled asset",
            resourceType: asset.resource_type ?? input.resourceType,
            format: asset.format ?? "",
            sizeBytes: asset.bytes ?? 0,
            createdAt: asset.created_at ?? null,
            secureUrl: asset.secure_url ?? null,
            folder: asset.folder ?? null,
            tags: asset.tags ?? [],
            durationSeconds: asset.duration ?? null,
            mediaKind: input.resourceType === "video"
              ? (audioFormats.has((asset.format ?? "").toLowerCase()) ? "audio" : "video")
              : input.resourceType,
          }));

        return {
          assets,
          nextCursor: payload.next_cursor ?? null,
          totalCount: payload.total_count ?? null,
          resourceType: input.resourceType,
          mediaKind: input.mediaKind,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error("[mediaRouter] Cloudinary listing failed:", error);
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: "Unable to retrieve assets from Cloudinary. Check the Vercel integration and try again.",
        });
      }
    }),

  /**
   * Archive a Cloudinary asset to Supabase Storage and log the upload.
   * Returns the Supabase storage URL.
   */
  archiveToSupabase: adminQuery
    .input(
      z.object({
        cloudinaryUrl: z.string().url().refine((value) => {
          try {
            const url = new URL(value);
            return url.protocol === "https:" && url.hostname === "res.cloudinary.com" && !url.username && !url.password;
          } catch {
            return false;
          }
        }, "Only secure Cloudinary asset URLs are accepted"),
        fileName: z.string().max(500),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { cloudinaryUrl, fileName } = input;
      if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Supabase Storage is not configured." });
      }

      try {
        // Fetch only verified Cloudinary URLs; reject oversized or unexpected media.
        const fileResponse = await fetch(cloudinaryUrl, { redirect: "error" });
        if (!fileResponse.ok) {
          throw new Error(`Failed to fetch Cloudinary file: ${fileResponse.statusText}`);
        }

        const mimeType = (fileResponse.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        if (
          (!mimeType.startsWith("image/") && !mimeType.startsWith("video/") && !mimeType.startsWith("audio/")) ||
          mimeType === "image/svg+xml"
        ) {
          throw new Error("Only image, video and audio uploads are supported.");
        }
        const declaredLength = Number(fileResponse.headers.get("content-length") ?? 0);
        const maxBytes = 15 * 1024 * 1024;
        if (declaredLength > maxBytes) throw new Error("Media file exceeds the 15 MB limit.");
        const fileBuffer = await readLimitedBody(fileResponse, maxBytes);

        const safeFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 180) || "upload";
        const storagePath = "media/" + Date.now() + "_" + safeFileName;

        // Upload to Supabase Storage via REST API
        const uploadResponse = await fetch(
          `${env.supabaseUrl}/storage/v1/object/media-uploads/${storagePath}`,
          {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${env.supabaseServiceRoleKey}`,
              "Content-Type": mimeType,
              "x-upsert": "true",
            },
            body: fileBuffer,
          }
        );

        if (!uploadResponse.ok) {
          throw new Error(`Supabase storage upload failed: ${uploadResponse.statusText}`);
        }

        const supabaseUrl = `${env.supabaseUrl}/storage/v1/object/public/media-uploads/${storagePath}`;

        // Log the upload record
        await logMediaUpload({
          userId: ctx.user.id,
          cloudinaryUrl,
          supabaseUrl,
          fileName,
          mimeType,
          size: fileBuffer.byteLength,
        });

        return { supabaseUrl };
      } catch (err) {
        console.error("[mediaRouter] archiveToSupabase error:", err);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to archive media to Supabase",
        });
      }
    }),
});
