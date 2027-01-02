import assert from 'node:assert/strict';
import test from 'node:test';
import { canUseElevatedAdminProcedures } from './admin-procedure-access';

test('allows the verified current Super Admin regardless of mirrored profile role', () => {
  assert.equal(canUseElevatedAdminProcedures('user', true), true);
});

test('allows Elevated Admin', () => {
  assert.equal(canUseElevatedAdminProcedures('elevated_admin', false), true);
});

test('does not grant elevated procedures to ordinary platform Admin', () => {
  assert.equal(canUseElevatedAdminProcedures('admin', false), false);
});

test('rejects members and missing identities', () => {
  assert.equal(canUseElevatedAdminProcedures('user', false), false);
  assert.equal(canUseElevatedAdminProcedures(null, false), false);
  assert.equal(canUseElevatedAdminProcedures(undefined, false), false);
});
