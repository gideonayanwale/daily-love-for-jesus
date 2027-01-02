import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAppRouter } from './trpc.router';

test('admin notification summary reads the same content database used for writes', async () => {
  const items = [{
    id: 41,
    title: 'Admin notice',
    body: 'A test notification',
    category: 'announcement',
    isRead: false,
    createdAt: new Date('2027-01-02T12:00:00.000Z'),
  }];
  let contentSelectCalls = 0;
  let contentUpdateCalls = 0;
  const contentDb = {
    select(selection: Record<string, unknown>) {
      contentSelectCalls += 1;
      return {
        from() {
          return {
            where() {
              if (Object.prototype.hasOwnProperty.call(selection, 'count')) {
                return Promise.resolve([{ count: 1 }]);
              }
              return {
                orderBy() {
                  return {
                    limit: async () => items,
                  };
                },
              };
            },
          };
        },
      };
    },
    update() {
      contentUpdateCalls += 1;
      return {
        set() {
          return {
            where() {
              return {
                returning: async () => [{ id: 41 }],
              };
            },
          };
        },
      };
    },
  };
  const accountDb = {
    select() {
      throw new Error('Notification rows must not be read from the account database.');
    },
    update() {
      throw new Error('Notification read state must not be written to the account database.');
    },
  };
  const databaseService = {
    getContentDb: () => contentDb,
    getAccountDb: () => accountDb,
  };
  const router = buildAppRouter(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    databaseService as any,
  );
  const caller = router.createCaller({
    req: {},
    res: {},
    user: { id: 'admin-1', role: 'elevated_admin' },
    isSuperAdmin: false,
  });

  const summary = await caller.notifications.summary();
  assert.equal(summary.items[0]?.id, 41);
  assert.equal(summary.unreadCount, 1);
  assert.equal(summary.canSend, true);
  assert.equal(contentSelectCalls, 2);

  await caller.notifications.markDashboardRead({ id: 41 });
  assert.equal(contentUpdateCalls, 1);
});
