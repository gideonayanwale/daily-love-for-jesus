import { z } from "zod";
import { createRouter, adminQuery, elevatedAdminQuery } from "./middleware";
import { env } from "./lib/env";
import { getDb } from "./queries/connection";
import { telegramMessages } from "@db/schema";
import { TRPCError } from "@trpc/server";
import {
  listTelegramMessages,
  getTelegramMessageById,
  markTelegramMessageProcessed,
  insertTelegramMessage,
} from "./queries/telegram";
import { parseAndCreateDevotional } from "./lib/devotionalParser";
import { broadcastDevotionalChanged } from "./devotionalRouter";

export const telegramRouter = createRouter({
  status: adminQuery.query(async ({ ctx }) => {
    const channelConfigured = Boolean(env.telegramChannelId.trim());
    const webhookSecretConfigured = Boolean(env.telegramWebhookSecret.trim());
    const expectedWebhookUrl = new URL("/api/telegram/webhook", ctx.req.url).toString();
    if (!env.telegramBotToken?.trim()) return { configured: false, channelConfigured, webhookSecretConfigured, canRegisterWebhook: false, reachable: false, webhookConfigured: false, webhookMatchesCurrentApi: false, pendingUpdateCount: 0, lastErrorMessage: null };
    try {
      const response = await fetch("https://api.telegram.org/bot" + env.telegramBotToken + "/getWebhookInfo", { signal: AbortSignal.timeout(8000) });
      const result = await response.json() as { ok?: boolean; description?: string; result?: { url?: string; pending_update_count?: number; last_error_message?: string } };
      if (!response.ok || result.ok !== true || !result.result) return { configured: true, channelConfigured, webhookSecretConfigured, canRegisterWebhook: false, reachable: false, webhookConfigured: false, webhookMatchesCurrentApi: false, pendingUpdateCount: 0, lastErrorMessage: result.description ?? "Telegram Bot API returned an unsuccessful response." };
      return { configured: true, channelConfigured, webhookSecretConfigured, canRegisterWebhook: channelConfigured && webhookSecretConfigured && result.result.url !== expectedWebhookUrl, reachable: true, webhookConfigured: Boolean(result.result.url), webhookMatchesCurrentApi: result.result.url === expectedWebhookUrl, pendingUpdateCount: result.result.pending_update_count ?? 0, lastErrorMessage: result.result.last_error_message ?? null };
    } catch {
      return { configured: true, channelConfigured, webhookSecretConfigured, canRegisterWebhook: false, reachable: false, webhookConfigured: false, webhookMatchesCurrentApi: false, pendingUpdateCount: 0, lastErrorMessage: "Could not reach the Telegram Bot API." };
    }
  }),
  registerWebhook: adminQuery.mutation(async ({ ctx }) => {
    if (!env.telegramBotToken?.trim() || !env.telegramChannelId.trim() || !env.telegramWebhookSecret.trim()) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure the Telegram bot token, channel ID, and webhook secret on the server first." });
    }
    const webhookUrl = new URL("/api/telegram/webhook", ctx.req.url);
    if (webhookUrl.protocol !== "https:") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Telegram webhook registration requires a public HTTPS API URL." });
    }
    const response = await fetch("https://api.telegram.org/bot" + env.telegramBotToken + "/setWebhook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl.toString(),
        secret_token: env.telegramWebhookSecret,
        allowed_updates: ["channel_post", "message"],
        drop_pending_updates: false,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const result = await response.json() as { ok?: boolean; description?: string };
    if (!response.ok || result.ok !== true) {
      throw new TRPCError({ code: "BAD_GATEWAY", message: result.description ?? "Telegram rejected webhook registration." });
    }
    return { success: true, webhookUrl: webhookUrl.toString() };
  }),
  // Authenticated fallback procedure. Telegram's public webhook is handled by the secret-validated Hono route.
  webhook: elevatedAdminQuery
    .input(
      z.object({
        updateId: z.number().int().nonnegative(),
        message: z
          .object({
            messageId: z.number().int().positive(),
            chat: z.object({
              id: z.number().int(),
              title: z.string().optional(),
            }),
            from: z
              .object({
                id: z.number(),
                firstName: z.string(),
                username: z.string().optional(),
              })
              .optional(),
            text: z.string().max(10000).optional(),
            caption: z.string().max(10000).optional(),
            date: z.number().int().nonnegative(),
          })
          .optional(),
        channelPost: z
          .object({
            messageId: z.number().int().positive(),
            chat: z.object({
              id: z.number().int(),
              title: z.string().max(255).optional(),
            }),
            text: z.string().max(10000).optional(),
            caption: z.string().max(10000).optional(),
            date: z.number().int().nonnegative(),
          })
          .optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();

      const message = input.message ?? input.channelPost;
      if (!message) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No message data found",
        });
      }

      const configuredChannel = env.telegramChannelId.trim();
      if (!configuredChannel || configuredChannel !== String(message.chat.id)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Message is not from the configured Telegram channel." });
      }

      const text = message.text ?? message.caption ?? "";
      if (!text.trim()) {
        return { status: "ignored", reason: "empty_message" };
      }

      // Store once per Telegram chat/message pair; the unique index protects concurrent retries.
      const storedMessage = await insertTelegramMessage({
        messageId: message.messageId,
        chatId: message.chat.id,
        chatTitle: message.chat.title ?? null,
        senderId: input.message?.from?.id ?? null,
        senderName: input.message?.from?.firstName ?? null,
        text,
        processed: false,
        receivedAt: new Date(message.date * 1000),
      });
      if (!storedMessage) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Telegram message could not be stored." });
      }
      if (storedMessage.processed) {
        return { status: "duplicate", id: storedMessage.id };
      }

      // Try to auto-create devotional from message
      const devotionalId = await parseAndCreateDevotional(db, storedMessage.id, text);
      if (devotionalId !== null) {
        await broadcastDevotionalChanged(devotionalId, "import");
      }

      return {
        status: "processed",
        messageId: storedMessage.id,
        devotionalId,
      };
    }),

  // Admin-only: list stored Telegram messages
  messages: adminQuery
    .input(
      z
        .object({
          limit: z.number().min(1).max(100).default(20),
          offset: z.number().min(0).default(0),
          processed: z.boolean().optional(),
        })
        .optional()
    )
    .query(async ({ input }) => {
      return listTelegramMessages({
        limit: input?.limit ?? 20,
        offset: input?.offset ?? 0,
        processedFilter: input?.processed,
      });
    }),

  // Admin-only: manually process a stored Telegram message into a devotional
  processMessage: adminQuery
    .input(z.object({ messageId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();

      const message = await getTelegramMessageById(input.messageId);

      if (!message) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Message not found",
        });
      }

      if (message.processed) {
        return { status: "already_processed", devotionalId: message.devotionalId };
      }

      const devotionalId = await parseAndCreateDevotional(db, message.id, message.text);

      if (devotionalId !== null) {
        await markTelegramMessageProcessed(message.id, devotionalId);
        await broadcastDevotionalChanged(devotionalId, "import");
      }

      return { status: "processed", devotionalId };
    }),

  // Elevated admin: paste raw Telegram message text and ingest it directly
  ingestPasted: elevatedAdminQuery
    .input(z.object({ text: z.string().trim().min(10).max(10000) }))
    .mutation(async ({ input }) => {
      const db = await getDb();

      const result = await db
        .insert(telegramMessages)
        .values({
          messageId: Date.now(),
          chatId: 0,
          chatTitle: "manual",
          senderId: null,
          senderName: null,
          text: input.text,
          processed: false,
          receivedAt: new Date(),
        })
        .$returningId();

      const messageId = result[0].id;

      const devotionalId = await parseAndCreateDevotional(db, messageId, input.text);
      if (devotionalId !== null) await broadcastDevotionalChanged(devotionalId, "import");

      return { devotionalId: devotionalId ?? null, messageId };
    }),
});
