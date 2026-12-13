import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { DevotionalsService } from '../devotionals/devotionals.service';
import { TelegramService } from '../telegram/telegram.service';
import { SyncService } from '../sync/sync.service';

@Injectable()
export class TasksService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TasksService.name);
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly devotionalsService: DevotionalsService,
    private readonly telegramService: TelegramService,
    private readonly syncService: SyncService,
  ) {}

  onModuleInit() {
    this.logger.log('Background schedulers active (devotional checks, Telegram ingest, database replication)');
    const warmupTimer = setTimeout(() => {
      void this.checkTodayDevotional();
      void this.checkDatabaseHealth();
    }, 10000);
    this.timers.push(warmupTimer);

    const telegramInterval = setInterval(() => { void this.processTelegramQueue(); }, 15 * 60 * 1000);
    this.timers.push(telegramInterval);

    // 02:00 West Africa Time (UTC+1) = 01:00 UTC.
    this.scheduleDailyAtUtcHour(1, () => { void this.runNightlyReplication(); });
    this.scheduleDailyAtUtcHour(5, () => { void this.checkTodayDevotional(); });
  }

  onModuleDestroy() {
    for (const timer of this.timers) clearTimeout(timer);
  }

  async runNightlyReplication() {
    this.logger.log('Starting nightly user and published-devotional replication (02:00 WAT).');
    try {
      const results = await this.syncService.runSync();
      const failures = results.flatMap((result) => result.errors);
      if (failures.length) this.logger.error(`Nightly replication completed with ${failures.length} error(s).`);
      else this.logger.log(`Nightly replication completed: ${results.reduce((sum, result) => sum + result.rowsSynced, 0)} row(s).`);
    } catch (error) {
      this.logger.error('Nightly replication failed', error instanceof Error ? error.stack : undefined);
    }
  }

  async checkTodayDevotional() {
    try {
      const today = await this.devotionalsService.getToday();
      if (today) this.logger.log(`Today's devotional confirmed: "${today.title}"`);
      else this.logger.warn('No devotional specifically assigned for today.');
    } catch (error) {
      this.logger.error('Devotional check failed', error instanceof Error ? error.stack : undefined);
    }
  }

  async processTelegramQueue() {
    try {
      const result = await this.telegramService.listMessages(20, 0, false);
      for (const message of result?.items ?? []) await this.telegramService.processMessage(message.id);
    } catch {
      // Telegram ingestion is optional when integration credentials are absent.
    }
  }

  async checkDatabaseHealth() {
    try {
      const health = await this.syncService.checkHealth();
      this.logger.log(`Database health: Neon [${health.neon.connected ? 'CONNECTED' : 'UNAVAILABLE'}], Supabase [${health.supabase.connected ? 'CONNECTED' : 'UNAVAILABLE'}]`);
    } catch (error) {
      this.logger.warn('Database health check failed', error instanceof Error ? error.message : 'unknown error');
    }
  }

  private scheduleDailyAtUtcHour(targetUtcHour: number, callback: () => void) {
    const now = new Date();
    const next = new Date();
    next.setUTCHours(targetUtcHour, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    const delayMs = next.getTime() - now.getTime();
    this.logger.log(`Next scheduled task at ${targetUtcHour.toString().padStart(2, '0')}:00 UTC in ${Math.round(delayMs / 60000)} minutes`);
    const firstTimer = setTimeout(() => {
      callback();
      const recurring = setInterval(callback, 24 * 60 * 60 * 1000);
      this.timers.push(recurring);
    }, delayMs);
    this.timers.push(firstTimer);
  }
}
