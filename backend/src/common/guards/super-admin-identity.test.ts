import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isConfiguredSuperAdmin } from './super-admin-identity';

const configuration = {
  userId: '52a2ed16-db2c-4257-afc7-820cd88e4404',
  email: 'ayanwalegideon@gmail.com',
};

test('Super Admin requires the exact configured Supabase user ID and email', () => {
  assert.equal(
    isConfiguredSuperAdmin(
      { id: configuration.userId, email: configuration.email },
      configuration,
    ),
    true,
  );
});

test('Super Admin email comparison is case-insensitive and whitespace-safe', () => {
  assert.equal(
    isConfiguredSuperAdmin(
      { id: configuration.userId, email: '  AyanwaleGideon@Gmail.com ' },
      configuration,
    ),
    true,
  );
});

test('matching email without the configured user ID is not Super Admin', () => {
  assert.equal(
    isConfiguredSuperAdmin({ id: 'another-user', email: configuration.email }, configuration),
    false,
  );
});

test('matching user ID with a different email is not Super Admin', () => {
  assert.equal(
    isConfiguredSuperAdmin(
      { id: configuration.userId, email: 'other@example.com' },
      configuration,
    ),
    false,
  );
});

test('missing either configured identity value fails closed', () => {
  assert.equal(
    isConfiguredSuperAdmin({ id: configuration.userId, email: configuration.email }, {
      userId: configuration.userId,
    }),
    false,
  );
  assert.equal(
    isConfiguredSuperAdmin({ id: configuration.userId, email: configuration.email }, {
      email: configuration.email,
    }),
    false,
  );
});
