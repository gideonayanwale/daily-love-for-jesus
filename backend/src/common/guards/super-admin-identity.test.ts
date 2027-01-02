import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isConfiguredSuperAdmin } from './super-admin-identity';

test('deprecated environment-based Super Admin helper always fails closed', () => {
  assert.equal(
    isConfiguredSuperAdmin(
      { id: '52a2ed16-db2c-4257-afc7-820cd88e4404', email: 'ayanwalegideon@gmail.com' },
      { userId: '52a2ed16-db2c-4257-afc7-820cd88e4404', email: 'ayanwalegideon@gmail.com' },
    ),
    false,
  );
  assert.equal(
    isConfiguredSuperAdmin({ id: 'user-id', email: 'admin@example.test' }),
    false,
  );
});
