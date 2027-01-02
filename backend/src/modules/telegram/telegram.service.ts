import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../database/database.service';
import * as schema from '@db/schema';
import { and, eq, desc, sql } from 'drizzle-orm';

@Injectable()
export class TelegramService {
  private readonly logger = new Logger(TelegramService.name);

  constructor(
    private readonly dbService: DatabaseService,
    private readonly configService: ConfigService,
  ) {}

  async handleWebhookUpdate(update: any) {
    const message = update.message ?? update.channel_post ?? update.channelPost;
    if (!message) {
      return { status: 'ignored', reason: 'no_message' };
    }

    const text = message.text ?? message.caption ?? '';
    if (!text.trim()) {
      return { status: 'ignored', reason: 'empty_message' };
    }

    const db = this.dbService.getDb();
    const messageId = message.message_id ?? message.messageId;
    const chatId = message.chat?.id;

    const from = message.from ?? {};
    const messageDate = message.date ? new Date(message.date * 1000) : new Date();

    const inserted = await db
      .insert(schema.telegramMessages)
      .values({
        messageId,
        chatId,
        chatTitle: message.chat?.title ?? null,
        senderId: from.id ?? null,
        senderName: from.first_name ?? from.firstName ?? null,
        text,
        processed: false,
        receivedAt: messageDate,
      })
      .onConflictDoNothing({
        target: [schema.telegramMessages.messageId, schema.telegramMessages.chatId],
      })
      .returning({ id: schema.telegramMessages.id });

    let storedId = inserted[0]?.id;
    if (!storedId) {
      const duplicate = await db
        .select()
        .from(schema.telegramMessages)
        .where(and(
          eq(schema.telegramMessages.messageId, messageId),
          eq(schema.telegramMessages.chatId, chatId),
        ))
        .limit(1);
      const existing = duplicate[0];
      if (!existing) throw new Error('Telegram update conflict could not be resolved.');
      if (existing.processed) return { status: 'duplicate', id: existing.id, devotionalId: existing.devotionalId };
      // A previous attempt may have stored the post but failed during draft creation.
      // Retry parsing the stored message instead of permanently dropping the retry.
      storedId = existing.id;
    }
    const devotionalId = await this.tryCreateDevotionalFromText(db, storedId, text);
    await this.broadcastTelegramMessageReceived(storedId, Boolean(devotionalId));
    if (devotionalId) await this.broadcastDevotionalChanged(devotionalId, 'import');

    return {
      status: devotionalId ? 'draft_created' : 'stored_for_review',
      messageId: storedId,
      devotionalId,
    };
  }

  async listMessages(limit: number = 20, offset: number = 0, processed?: boolean) {
    const db = this.dbService.getDb();

    let query = db.select().from(schema.telegramMessages);
    if (processed !== undefined) {
      query = query.where(eq(schema.telegramMessages.processed, processed));
    }

    const items = await query
      .orderBy(desc(schema.telegramMessages.receivedAt))
      .limit(limit)
      .offset(offset);

    const countResult = await db
      .select({ count: sql<number>`count(*)` })
      .from(schema.telegramMessages)
      .where(processed !== undefined ? eq(schema.telegramMessages.processed, processed) : undefined);

    return {
      items,
      total: Number(countResult[0]?.count ?? 0),
    };
  }

  async processMessage(messageId: number) {
    const db = this.dbService.getDb();
    const rows = await db
      .select()
      .from(schema.telegramMessages)
      .where(eq(schema.telegramMessages.id, messageId))
      .limit(1);

    const message = rows[0];
    if (!message) {
      return { status: 'not_found' };
    }

    if (message.processed) {
      return { status: 'already_processed', devotionalId: message.devotionalId };
    }

    const devotionalId = await this.tryCreateDevotionalFromText(db, message.id, message.text);
    await this.broadcastTelegramMessageReceived(message.id, Boolean(devotionalId));
    if (devotionalId) await this.broadcastDevotionalChanged(devotionalId, 'import');
    return { status: devotionalId ? 'draft_created' : 'stored_for_review', devotionalId };
  }

  private async broadcastDevotionalChanged(id: number, action: string): Promise<void> {
    const supabaseUrl = this.configService.get<string>('supabase.url') || process.env.SUPABASE_URL;
    const serviceRoleKey = this.configService.get<string>('supabase.serviceRoleKey') || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey) return;

    try {
      const response = await fetch(`${supabaseUrl}/realtime/v1/api/broadcast?private=true`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({
          messages: [{
            topic: 'devotionals',
            event: 'devotional_changed',
            payload: { id, action },
          }, {
            topic: 'admin:devotionals',
            event: 'devotional_changed',
            payload: { id, action },
          }],
        }),
      });
      if (!response.ok) {
        this.logger.error(`Supabase Realtime broadcast failed: ${response.status} ${await response.text()}`);
      }
    } catch (error: unknown) {
      this.logger.error('Supabase Realtime broadcast failed', error instanceof Error ? error.stack : undefined);
    }
  }

  private async broadcastTelegramMessageReceived(id: number, hasDraft: boolean): Promise<void> {
    const supabaseUrl = this.configService.get<string>('supabase.url') || process.env.SUPABASE_URL;
    const serviceRoleKey = this.configService.get<string>('supabase.serviceRoleKey') || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey) return;
    try {
      const response = await fetch(`${supabaseUrl}/realtime/v1/api/broadcast?private=true`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({
          messages: [{
            topic: 'admin:devotionals',
            event: 'telegram_message_received',
            payload: { id, hasDraft },
          }],
        }),
      });
      if (!response.ok) this.logger.error(`Telegram admin Realtime broadcast failed: ${response.status} ${await response.text()}`);
    } catch (error: unknown) {
      this.logger.error('Telegram admin Realtime broadcast failed', error instanceof Error ? error.stack : undefined);
    }
  }

  private async tryCreateDevotionalFromText(
    db: any,
    telegramMessageId: number,
    text: string,
  ): Promise<number | null> {
    try {
      const lines = text.split('\n').filter((l: string) => l.trim());
      if (lines.length === 0) return null;

      const title = lines[0].replace(/^title\s*[:：]\s*/i, '').substring(0, 200);
      const scripturePattern = /(\d?\s?[A-Za-z]+\s?\d+[:\d\-]+)/;
      let scripture = '';
      let scriptureText = '';
      let body = '';
      let prayer = '';

      for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(scripturePattern);
        if (match) {
          scripture = match[0];
          let j = i + 1;
          const scriptureLines = [];
          while (
            j < lines.length &&
            !lines[j].match(/^(Reflection|Mediation|Prayer|Thought|Body)/i)
          ) {
            scriptureLines.push(lines[j]);
            j++;
          }
          scriptureText = scriptureLines.join('\n').substring(0, 1000);
          break;
        }
      }

      const bodyText = text.substring(title.length).trim();
      const prayerMarkers = ['prayer:', 'let us pray:', 'prayer'];
      let prayerIndex = -1;
      for (const marker of prayerMarkers) {
        const idx = bodyText.toLowerCase().indexOf(marker);
        if (idx !== -1) {
          prayerIndex = idx;
          break;
        }
      }

      if (prayerIndex !== -1) {
        body = bodyText.substring(0, prayerIndex).trim().substring(0, 2000);
        prayer = bodyText.substring(prayerIndex).trim().substring(0, 1000);
      } else {
        body = bodyText.substring(0, 2000);
      }
      if (!body.trim()) body = title;

      const inserted = await db
        .insert(schema.devotionals)
        .values({
          title,
          scripture: scripture || null,
          scriptureText: scriptureText || null,
          body,
          prayer: prayer || null,
          source: 'telegram',
          telegramMessageId,
          devotionalDate: new Date(),
          isPublished: false,
        })
        .onConflictDoNothing({ target: schema.devotionals.telegramMessageId })
        .returning({ id: schema.devotionals.id });

      let devotionalId = inserted[0]?.id;
      if (!devotionalId) {
        const existing = await db
          .select({ id: schema.devotionals.id })
          .from(schema.devotionals)
          .where(eq(schema.devotionals.telegramMessageId, telegramMessageId))
          .limit(1);
        devotionalId = existing[0]?.id;
      }
      if (!devotionalId) return null;

      await db
        .update(schema.telegramMessages)
        .set({ processed: true, devotionalId })
        .where(eq(schema.telegramMessages.id, telegramMessageId));

      return devotionalId;
    } catch (error: any) {
      this.logger.error(`Failed to create devotional from Telegram text: ${error.message}`);
      return null;
    }
  }
}
