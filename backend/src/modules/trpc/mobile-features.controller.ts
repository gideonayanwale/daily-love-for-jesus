import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { SupabaseAuthGuard } from '../../common/guards/supabase-auth.guard';
import { TrpcService } from './trpc.service';

@ApiTags('Mobile Features')
@ApiBearerAuth()
@UseGuards(SupabaseAuthGuard)
@Controller('api/mobile')
export class MobileFeaturesController {
  constructor(private readonly trpcService: TrpcService) {}

  private async caller(req: Request, res: Response) {
    const context = await this.trpcService.createContext({ req, res });
    if (!context.user || context.authError) {
      throw new UnauthorizedException('A valid signed-in session is required.');
    }
    return (this.trpcService.appRouter as any).createCaller(context);
  }


  @Get('notifications')
  async notificationSummary(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).notifications.summary();
  }

  @Post('notifications/:id/read')
  async markNotificationRead(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).notifications.markDashboardRead({ id: Number(id) });
  }

  @Post('notifications/broadcast')
  async sendNotificationBroadcast(
    @Body() body: { title: string; body: string; category?: 'announcement' | 'reminder' | 'system' },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).notifications.sendBroadcast({
      title: body.title, body: body.body, category: body.category ?? 'announcement',
    });
  }

  @Get('gathering/eligibility')
  @ApiOperation({ summary: 'Check membership eligibility for The Gathering' })
  async gatheringEligibility(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).gathering.eligibility();
  }

  @Get('gathering/boxes')
  @ApiOperation({ summary: 'List active suggestion boxes for eligible community members' })
  async gatheringBoxes(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).gathering.boxes();
  }


  @Post('gathering/boxes')
  @ApiOperation({ summary: 'Create an official suggestion box for an authorized administrator' })
  async createGatheringBox(
    @Body() body: { title: string; description?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).gathering.createBox({
      title: body.title,
      description: body.description,
    });
  }


  @Post('gathering/boxes/:boxId/status')
  async setGatheringBoxStatus(
    @Param('boxId') boxId: string,
    @Body() body: { status: 'active' | 'closed' | 'archived'; reason?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).gathering.setBoxStatus({
      boxId,
      status: body.status,
      reason: body.reason,
    });
  }

  @Get('gathering/boxes/:boxId/threads')
  async gatheringThreads(
    @Param('boxId') boxId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).gathering.threads({ boxId });
  }

  @Get('gathering/threads/:threadId/posts')
  async gatheringPosts(
    @Param('threadId') threadId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).gathering.posts({ threadId });
  }

  @Post('gathering/boxes/:boxId/threads')
  @ApiOperation({ summary: 'Create an anonymous discussion thread' })
  async createGatheringThread(
    @Param('boxId') boxId: string,
    @Body() body: { title: string; body?: string; attachments?: unknown[]; clientMutationId?: string; initialPostMutationId?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).gathering.createThread({
      boxId,
      title: body.title,
      body: body.body ?? '',
      attachments: body.attachments as any,
      clientMutationId: body.clientMutationId,
      initialPostMutationId: body.initialPostMutationId,
    });
  }

  @Post('gathering/threads/:threadId/posts')
  @ApiOperation({ summary: 'Create an anonymous post or threaded reply' })
  async createGatheringPost(
    @Param('threadId') threadId: string,
    @Body() body: { body?: string; parentPostId?: string; attachments?: unknown[]; clientMutationId?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).gathering.createPost({
      threadId,
      body: body.body ?? '',
      parentPostId: body.parentPostId,
      attachments: body.attachments as any,
      clientMutationId: body.clientMutationId,
    });
  }

  @Post('gathering/uploads/signature')
  @ApiOperation({ summary: 'Issue a short-lived Cloudinary upload signature for an eligible member' })
  async gatheringUploadSignature(
    @Body() body: { resourceType?: 'image' | 'video' | 'raw' },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).gathering.uploadSignature({
      resourceType: body.resourceType ?? 'image',
    });
  }

  @Post('gathering/posts/:postId/report')
  async reportGatheringPost(
    @Param('postId') postId: string,
    @Body() body: { reason: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).gathering.reportPost({ postId, reason: body.reason });
  }

  @Get('reading-journey/catalog')
  async readingPlanCatalog(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).readingJourney.catalog();
  }

  @Get('reading-journey/active')
  async activeReadingPlan(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).readingJourney.active();
  }

  @Get('reading-journey/analytics')
  async readingAnalytics(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).readingJourney.analytics();
  }

  @Post('reading-journey/start')
  async startReadingPlan(
    @Body() body: { planId: string; clientMutationId?: string; startDate?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).readingJourney.start({
      planId: body.planId,
      clientMutationId: body.clientMutationId,
      startDate: body.startDate ? new Date(body.startDate) : undefined,
    });
  }

  @Post('reading-journey/pause')
  async pauseReadingPlan(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).readingJourney.pause();
  }

  @Post('reading-journey/resume')
  async resumeReadingPlan(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return (await this.caller(req, res)).readingJourney.resume();
  }

  @Post('reading-journey/complete')
  async completeReadingChapter(
    @Body() body: { bookNumber: number; chapter: number },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return (await this.caller(req, res)).readingJourney.completeChapter({
      bookNumber: body.bookNumber,
      chapter: body.chapter,
    });
  }
}
