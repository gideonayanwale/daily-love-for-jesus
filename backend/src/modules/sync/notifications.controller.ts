import {
  BadRequestException,
  Controller,
  Get,
  Patch,
  Post,
  Param,
  ParseIntPipe,
  Body,
  Req,
  UseGuards,
  UnauthorizedException,
  NotFoundException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { and, desc, eq, gte } from 'drizzle-orm';
import { SupabaseAuthGuard } from '../../common/guards/supabase-auth.guard';
import { DatabaseService } from '../../database/database.service';
import * as schema from '../../database/schema';

@ApiTags('Notifications')
@Controller('api/notifications')
@UseGuards(SupabaseAuthGuard)
@ApiBearerAuth()
export class NotificationsController {
  constructor(private readonly databaseService: DatabaseService) {}

  private getUserId(request: any): string {
    const userId = request.user?.id;
    if (typeof userId !== 'string' || !userId) {
      throw new UnauthorizedException('A verified account is required.');
    }
    return userId;
  }

  @Get()
  @ApiOperation({ summary: 'List the signed-in user’s personal notifications' })
  async list(@Req() request: any) {
    const userId = this.getUserId(request);
    const db = this.databaseService.getContentDb();
    return db.select({
      id: schema.notifications.id,
      title: schema.notifications.title,
      body: schema.notifications.body,
      category: schema.notifications.category,
      resourceType: schema.notifications.resourceType,
      resourceId: schema.notifications.resourceId,
      isRead: schema.notifications.isRead,
      createdAt: schema.notifications.createdAt,
    }).from(schema.notifications)
      .where(eq(schema.notifications.userId, userId))
      .orderBy(desc(schema.notifications.createdAt))
      .limit(100);
  }

  @Patch('read-all')
  @ApiOperation({ summary: 'Mark all of the signed-in user’s notifications as read' })
  async markAllRead(@Req() request: any) {
    const userId = this.getUserId(request);
    const db = this.databaseService.getContentDb();
    const updated = await db.update(schema.notifications)
      .set({ isRead: true })
      .where(and(
        eq(schema.notifications.userId, userId),
        eq(schema.notifications.isRead, false),
      ))
      .returning({ id: schema.notifications.id });
    return { success: true, updated: updated.length };
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark one of the signed-in user’s notifications as read' })
  async markRead(@Param('id', ParseIntPipe) id: number, @Req() request: any) {
    const userId = this.getUserId(request);
    const db = this.databaseService.getContentDb();
    const updated = await db.update(schema.notifications)
      .set({ isRead: true })
      .where(and(
        eq(schema.notifications.id, id),
        eq(schema.notifications.userId, userId),
      ))
      .returning({ id: schema.notifications.id });
    if (!updated.length) throw new NotFoundException('Notification not found.');
    return { success: true };
  }

  @Post('security-event')
  @ApiOperation({ summary: 'Record a verified sign-in or account-creation notice for this user' })
  async recordSecurityEvent(
    @Body() body: { eventType?: string },
    @Req() request: any,
  ) {
    const userId = this.getUserId(request);
    if (body?.eventType !== 'sign_in' && body?.eventType !== 'account_created') {
      throw new BadRequestException('Unsupported security event.');
    }

    const db = this.databaseService.getContentDb();
    const eventType = body.eventType;
    const recent = await db.select({ id: schema.notifications.id })
      .from(schema.notifications)
      .where(and(
        eq(schema.notifications.userId, userId),
        eq(schema.notifications.category, 'system'),
        eq(schema.notifications.resourceType, 'security'),
        eq(schema.notifications.resourceId, eventType),
        gte(schema.notifications.createdAt, new Date(Date.now() - 15 * 60 * 1000)),
      ))
      .limit(1);
    if (recent.length) return { recorded: false };

    const profileNow = new Date();
    const profile = request.user;
    await db.insert(schema.users).values({
      id: userId,
      email: profile.email ?? null,
      name: profile.name ?? 'Believer',
      avatar: profile.avatar ?? null,
      role: 'user',
      createdAt: profile.createdAt instanceof Date ? profile.createdAt : profile.createdAt ? new Date(profile.createdAt) : profileNow,
      updatedAt: profileNow,
      lastSignInAt: profile.lastSignInAt instanceof Date ? profile.lastSignInAt : profile.lastSignInAt ? new Date(profile.lastSignInAt) : profileNow,
    }).onConflictDoNothing({ target: schema.users.id });

    const details = eventType === 'sign_in'
      ? {
          title: 'New sign-in to your account',
          body: 'A sign-in to your Daily Love for Jesus account was completed.',
        }
      : {
          title: 'Your account is ready',
          body: 'Your Daily Love for Jesus account was created successfully.',
        };
    await db.insert(schema.notifications).values({
      userId,
      title: details.title,
      body: details.body,
      category: 'system',
      resourceType: 'security',
      resourceId: eventType,
      isRead: false,
    });

    const supabaseUrl = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (supabaseUrl && serviceRoleKey) {
      try {
        await fetch(`${supabaseUrl}/realtime/v1/api/broadcast?private=true`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
          body: JSON.stringify({
            messages: [{
              topic: `user-notifications:${userId}`,
              event: 'notification_created',
              payload: { category: 'system' },
            }],
          }),
        });
      } catch (error) {
        console.warn('[notifications] Security event realtime broadcast failed:', error);
      }
    }
    return { recorded: true };
  }
}
