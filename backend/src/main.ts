import './register-paths';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ValidationPipe, Logger } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { TrpcService } from './modules/trpc/trpc.service';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { createHmac } from 'node:crypto';
import * as cookie from 'cookie';
import { DatabaseService } from './database/database.service';
import { auditLogs } from '@db/schema';

let cachedServer: express.Express | null = null;

export async function createApp(): Promise<{ app: NestExpressApplication; expressApp: express.Express }> {
  const expressApp = express();
  // Nest's default parser detection calls the deprecated app.router getter on Express 5.
  // Register the parsers explicitly and disable Nest's automatic parser registration.
  expressApp.use(express.json());
  expressApp.use(express.urlencoded({ extended: true }));
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    new ExpressAdapter(expressApp),
    { bodyParser: false },
  );
  const configService = app.get(ConfigService);

  // Global filters & pipes
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
    }),
  );

  // CORS - Support Web SPA and Mobile (Expo, Android/iOS Emulators, Physical Devices)
  const isProduction = configService.get<string>('nodeEnv') === 'production';
  const frontendUrlRaw = configService.get<string>('frontendUrl') || (isProduction ? '' : 'http://localhost:3000');

  // Parse comma-separated domains and normalize by removing trailing slashes
  const configuredOrigins = frontendUrlRaw
    .split(',')
    .map((url) => url.trim().replace(/\/$/, ''))
    .filter(Boolean);

  const defaultLocalOrigins = [
    'http://localhost:3000',
    'http://localhost:5173',
    'http://localhost:8081',
    'http://localhost:19000',
    'http://localhost:19006',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:8081',
    'capacitor://localhost',
    'ionic://localhost',
  ];

  const allowedOrigins = new Set<string>([
    ...configuredOrigins,
    ...(!isProduction ? defaultLocalOrigins : []),
  ]);

  app.enableCors({
    origin: (origin, callback) => {
      // Allow non-browser requests (mobile apps, curl, server-to-server) with no Origin header
      if (!origin) {
        callback(null, true);
        return;
      }

      const normalizedOrigin = origin.replace(/\/$/, '');

      // 1. Direct match with configured origins
      if (allowedOrigins.has(normalizedOrigin)) {
        callback(null, true);
        return;
      }

      // In non-production, allow all localhost ports
      if (!isProduction && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalizedOrigin)) {
        callback(null, true);
        return;
      }

      callback(new Error(`CORS: origin '${origin}' is not allowed`), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-secret', 'Accept', 'x-requested-with', 'x-client-path', 'x-analytics-consent', 'x-anonymous-session'],
    maxAge: 86400,
  });

  if (isProduction) app.set('trust proxy', 1);

  // Anonymous page analytics must run in the NestJS production entrypoint.
  // The legacy Hono middleware is not part of the Vercel multi-service runtime.
  const databaseService = app.get(DatabaseService);
  const analyticsSecret = configService.get<string>('security.appSecret') || '';
  const recentAnonymousVisits = new Map<string, number>();
  const anonymousVisitWindowMs = 60_000;
  const anonymousVisitMaxEntries = 20_000;

  expressApp.use((req, _res, next) => {
    if (req.method !== 'GET') return next();

    const authorization = req.headers.authorization || '';
    const cookies = cookie.parse(req.headers.cookie || '');
    const hasToken =
      authorization.toLowerCase().startsWith('bearer ') ||
      Boolean(cookies['sb-access-token']) ||
      Boolean(cookies['daily_love_token']);
    const hasConsent = req.headers['x-analytics-consent'] === 'granted';
    const rawSessionId = req.headers['x-anonymous-session'];
    const sessionId = typeof rawSessionId === 'string' && /^[0-9a-f-]{36}$/i.test(rawSessionId)
      ? rawSessionId
      : null;

    if (!hasToken && hasConsent && sessionId && analyticsSecret) {
      const ip = req.ip || req.socket.remoteAddress || null;
      const rawClientPath = req.headers['x-client-path'];
      const clientPath = (typeof rawClientPath === 'string' ? rawClientPath : '').split('?')[0];
      const requestPath = req.path || '/';
      const pagePath = /^\\/[a-zA-Z0-9/_-]{0,99}$/.test(clientPath) ? clientPath : requestPath;
      const isStaticAsset =
        pagePath.startsWith('/assets/') ||
        pagePath.startsWith('/_next/') ||
        /\\.(js|css|ico|png|jpg|jpeg|woff|woff2|map)$/i.test(pagePath);

      if (!isStaticAsset) {
        const rateKey = `${ip ?? 'unknown'}:${pagePath}`;
        const now = Date.now();
        const previousVisit = recentAnonymousVisits.get(rateKey);
        if (previousVisit === undefined || now - previousVisit >= anonymousVisitWindowMs) {
          if (recentAnonymousVisits.size >= anonymousVisitMaxEntries) {
            for (const [key, timestamp] of recentAnonymousVisits) {
              if (now - timestamp >= anonymousVisitWindowMs) recentAnonymousVisits.delete(key);
              if (recentAnonymousVisits.size < anonymousVisitMaxEntries) break;
            }
            if (recentAnonymousVisits.size >= anonymousVisitMaxEntries) {
              const oldestKey = recentAnonymousVisits.keys().next().value;
              if (oldestKey !== undefined) recentAnonymousVisits.delete(oldestKey);
            }
          }
          recentAnonymousVisits.set(rateKey, now);
          const visitorHash = ip
            ? createHmac('sha256', analyticsSecret).update(ip).digest('hex').slice(0, 40)
            : null;
          const userAgent = typeof req.headers['user-agent'] === 'string'
            ? req.headers['user-agent'].slice(0, 1000)
            : null;

          void (async () => {
            await databaseService.getDb().insert(auditLogs).values({
              action: 'anonymous_visit',
              resourceType: 'page',
              resourceId: pagePath,
              actorId: null,
              ipAddress: visitorHash,
              userAgent,
              metadata: { method: 'GET', timestamp: new Date().toISOString(), sessionId, consentVersion: 'v1' },
            });
          })().catch((error: unknown) => {
            console.error('[anonymous-tracking] Failed to log visit:', error);
          });
        }
      }
    }
    return next();
  });

  // Mount tRPC directly on Express after analytics middleware so opted-in guest GETs are recorded.
  // Nest's Express 5 route matcher calls the deprecated app.router getter.
  expressApp.use('/api/trpc', app.get(TrpcService).getExpressMiddleware());

  // Swagger OpenAPI Documentation
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Daily Love For Jesus - API')
    .setDescription('Modular NestJS Backend for Daily Love For Jesus Devotional & Community Platform')
    .setVersion('1.0.0')
    .addBearerAuth()
    .addTag('Auth', 'Authentication and profile management')
    .addTag('Bible', 'Holy Bible books, chapters, verses, translations, search, compare')
    .addTag('Hymns', 'Hymns catalog, search, and categories')
    .addTag('Devotionals', 'Daily devotionals feed and management')
    .addTag('Community', 'Sunday school groups, attendance, rosters, and push notifications')
    .addTag('Telegram', 'Telegram bot webhook and message ingestion')
    .addTag('Favorites', 'Bookmarks for verses, hymns, and devotionals')
    .addTag('Sync', 'Neon and Supabase PostgreSQL dual-database synchronization')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document, {
    customSiteTitle: 'Daily Love For Jesus API Docs',
  });

  return { app, expressApp };
}

// Standalone bootstrap for Render, Docker, Railway, and local development
async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const { app } = await createApp();
  const configService = app.get(ConfigService);
  const isProduction = configService.get<string>('nodeEnv') === 'production';

  // In production, serve frontend SPA static files if present
  const possiblePaths = [
    process.env.PUBLIC_DIR,
    path.resolve(__dirname, '../../app/dist/public'),
    path.resolve(__dirname, '../app/dist/public'),
    path.resolve(process.cwd(), '../app/dist/public'),
    path.resolve(process.cwd(), 'app/dist/public'),
    path.resolve(process.cwd(), 'dist/public'),
  ].filter(Boolean) as string[];

  const publicDir = possiblePaths.find((p) => fs.existsSync(p));
  if (isProduction && publicDir) {
    logger.log(`Serving static SPA frontend from: ${publicDir}`);
    app.use(express.static(publicDir));
    app.use((req, res, next) => {
      if (!req.path.startsWith('/api')) {
        res.sendFile(path.join(publicDir, 'index.html'));
      } else {
        next();
      }
    });
  }

  const port = configService.get<number>('port') || 4000;
  await app.listen(port, '0.0.0.0');

  logger.log(`🚀 NestJS Backend running at: http://localhost:${port}`);
  logger.log(`📖 Swagger API Documentation: http://localhost:${port}/api/docs`);
  logger.log(`⚡ tRPC API Endpoint: http://localhost:${port}/api/trpc`);
}

// Auto-run bootstrap when running directly in a standalone Node environment
if (!process.env.VERCEL) {
  bootstrap();
}

// Serverless entrypoint for Vercel
export default async function handler(req: any, res: any) {
  if (!cachedServer) {
    const { app, expressApp } = await createApp();
    await app.init();
    cachedServer = expressApp;
  }
  return cachedServer(req, res);
}
