import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as schema from '@db/schema';
import { test } from 'node:test';
import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { DatabaseService } from '../../database/database.service';
import type { AuthService } from '../auth/auth.service';
import type { BibleService } from '../bible/bible.service';
import type { CommunityService } from '../community/community.service';
import type { DevotionalsService } from '../devotionals/devotionals.service';
import type { FavoritesService } from '../favorites/favorites.service';
import type { HymnsService } from '../hymns/hymns.service';
import type { TelegramService } from '../telegram/telegram.service';
import { TrpcService } from './trpc.service';

type Profile = {
  id: string;
  email: string | null;
  name: string;
  avatar: string | null;
  role: 'user';
};

type AuthLookup = {
  data: { user: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null };
  error: Error | null;
};

function createContextHarness(options: {
  auth: AuthLookup;
  reads?: Profile[][];
  inserted?: Profile[];
  readError?: Error;
}) {
  let readIndex = 0;
  let selectCalls = 0;
  let insertCalls = 0;
  const loggedVisits: Array<Record<string, unknown>> = [];
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            selectCalls += 1;
            if (options.readError) throw options.readError;
            const rows = options.reads?.[readIndex] ?? [];
            readIndex += 1;
            return rows;
          },
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        if (table === schema.auditLogs) {
          loggedVisits.push(values as Record<string, unknown>);
          return Promise.resolve([]);
        }
        return {
          onConflictDoNothing: () => ({
            returning: async () => {
              insertCalls += 1;
              return options.inserted ?? [];
            },
          }),
        };
      },
    }),
  };

  const config = {
    get: (key: string) => {
      if (key === 'supabase.url') return 'https://example.supabase.co';
      if (key === 'supabase.anonKey') return 'test-anon-key';
      if (key === 'security.appSecret') return 'test-app-secret';
      return undefined;
    },
  };

  const service = new TrpcService(
    config as unknown as ConfigService,
    { getDb: () => db, getAccountDb: () => db, getNeonDb: () => null } as unknown as DatabaseService,
    {} as AuthService,
    {} as BibleService,
    {} as HymnsService,
    {} as DevotionalsService,
    {} as TelegramService,
    {} as FavoritesService,
    {} as CommunityService,
  );

  const serviceWithClient = service as unknown as {
    supabaseAdmin: {
      auth: { getUser: (token: string) => Promise<AuthLookup> };
      from: (table: string) => {
        insert: (values: unknown) => Promise<{ error: Error }>;
        select: (columns: string) => {
          eq: (column: string, value: string) => {
            maybeSingle: () => Promise<{ data: null; error: Error }>;
          };
        };
      };
    };
  };
  serviceWithClient.supabaseAdmin = {
    auth: { getUser: async () => options.auth },
    from: () => ({
      insert: async () => ({ error: new Error('Supabase REST fallback unavailable in this test') }),
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: new Error('Supabase REST fallback unavailable in this test') }),
        }),
      }),
    }),
  };

  const request = (headers: Record<string, string> = {}, method: 'GET' | 'POST' = 'POST') =>
    ({ method, headers, ip: '203.0.113.10', socket: { remoteAddress: '203.0.113.10' } }) as unknown as Request;

  return {
    service,
    request,
    response: {} as Response,
    get selectCalls() { return selectCalls; },
    get insertCalls() { return insertCalls; },
    loggedVisits,
  };
}

const authUser = {
  id: 'user-123',
  email: 'member@example.com',
  user_metadata: { full_name: 'Test Member', avatar_url: 'https://example.com/avatar.png' },
};
const profile: Profile = {
  id: authUser.id,
  email: authUser.email,
  name: 'Test Member',
  avatar: 'https://example.com/avatar.png',
  role: 'user',
};

test('valid Supabase session provisions a missing Supabase account profile', async () => {
  const harness = createContextHarness({
    auth: { data: { user: authUser }, error: null },
    reads: [[]],
    inserted: [profile],
  });

  const context = await harness.service.createContext({
    req: harness.request({ authorization: 'Bearer valid-access-token' }),
    res: harness.response,
  });

  assert.equal(context.authError, false);
  assert.equal(context.user?.id, profile.id);
  assert.equal(harness.selectCalls, 1);
  assert.equal(harness.insertCalls, 1);
});

test('invalid Supabase session fails closed without querying the profile database', async () => {
  const harness = createContextHarness({
    auth: { data: { user: null }, error: new Error('invalid token') },
  });

  const context = await harness.service.createContext({
    req: harness.request({ authorization: 'Bearer invalid-access-token' }),
    res: harness.response,
  });

  assert.equal(context.authError, true);
  assert.equal(context.user, undefined);
  assert.equal(harness.selectCalls, 0);
  assert.equal(harness.insertCalls, 0);
});

test('profile provisioning database errors fail closed', async () => {
  const harness = createContextHarness({
    auth: { data: { user: authUser }, error: null },
    readError: new Error('database unavailable'),
  });

  const context = await harness.service.createContext({
    req: harness.request({ authorization: 'Bearer valid-access-token' }),
    res: harness.response,
  });

  assert.equal(context.authError, true);
  assert.equal(context.user, undefined);
  assert.equal(harness.insertCalls, 0);
});

test('concurrent profile creation is recovered by reading the row after conflict', async () => {
  const harness = createContextHarness({
    auth: { data: { user: authUser }, error: null },
    reads: [[], [profile]],
    inserted: [],
  });

  const context = await harness.service.createContext({
    req: harness.request({ cookie: 'sb-access-token=valid-access-token' }),
    res: harness.response,
  });

  assert.equal(context.authError, false);
  assert.equal(context.user?.id, profile.id);
  assert.equal(harness.selectCalls, 2);
  assert.equal(harness.insertCalls, 1);
});

test('requests without credentials remain anonymous and do not access the profile database', async () => {
  const harness = createContextHarness({
    auth: { data: { user: null }, error: null },
  });

  const context = await harness.service.createContext({
    req: harness.request(),
    res: harness.response,
  });

  assert.equal(context.authError, false);
  assert.equal(context.user, undefined);
  assert.equal(harness.selectCalls, 0);
  assert.equal(harness.insertCalls, 0);
});
test('consented anonymous GETs record a pseudonymous page visit', async () => {
  const harness = createContextHarness({ auth: { data: { user: null }, error: null } });
  const sessionId = randomUUID();
  const context = await harness.service.createContext({
    req: harness.request({
      'x-analytics-consent': 'granted',
      'x-anonymous-session': sessionId,
      'x-client-path': '/bible/1/1',
      'user-agent': 'test browser',
    }, 'GET'),
    res: harness.response,
  });
  assert.equal(context.user, undefined);
  assert.equal(harness.loggedVisits.length, 1);
  assert.equal(harness.loggedVisits[0].action, 'anonymous_visit');
  assert.equal(harness.loggedVisits[0].resourceId, '/bible/1/1');
  assert.notEqual(harness.loggedVisits[0].ipAddress, '203.0.113.10');
  const metadata = harness.loggedVisits[0].metadata as { sessionId: string };
  assert.equal(metadata.sessionId, sessionId);
});

test('anonymous visits require explicit analytics consent', async () => {
  const harness = createContextHarness({ auth: { data: { user: null }, error: null } });
  await harness.service.createContext({
    req: harness.request({ 'x-anonymous-session': randomUUID(), 'x-client-path': '/bible' }, 'GET'),
    res: harness.response,
  });
  assert.equal(harness.loggedVisits.length, 0);
});

test('anonymous visit rate limiting prevents duplicate page logs within one minute', async () => {
  const harness = createContextHarness({ auth: { data: { user: null }, error: null } });
  const headers = {
    'x-analytics-consent': 'granted',
    'x-anonymous-session': randomUUID(),
    'x-client-path': '/bible',
  };
  await harness.service.createContext({ req: harness.request(headers, 'GET'), res: harness.response });
  await harness.service.createContext({ req: harness.request(headers, 'GET'), res: harness.response });
  assert.equal(harness.loggedVisits.length, 1);
});
