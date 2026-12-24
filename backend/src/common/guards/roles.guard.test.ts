import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';

function activate(role: string, requiredRoles: string[], isSuperAdmin = false) {
  const request = { user: { id: 'user-1', role }, isSuperAdmin };
  const reflector = { getAllAndOverride: () => requiredRoles };
  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  };
  return new RolesGuard(reflector as unknown as Reflector).canActivate(context as unknown as ExecutionContext);
}

test('RolesGuard rejects database admin and superadmin profile strings', async () => {
  await assert.rejects(() => activate('admin', ['admin']));
  await assert.rejects(() => activate('superadmin', ['superadmin']));
});

test('RolesGuard grants global admin access only to verified server identity', async () => {
  assert.equal(await activate('user', ['admin'], true), true);
  assert.equal(await activate('user', ['elevated_admin'], true), true);
  await assert.rejects(() => activate('user', ['admin'], false));
  await assert.rejects(() => activate('user', ['elevated_admin'], false));
});

test('Super Admin does not bypass unrelated group role requirements', async () => {
  await assert.rejects(() => activate('user', ['teacher'], true));
});

test('RolesGuard allows Elevated Admin only on explicitly elevated routes', async () => {
  assert.equal(await activate('elevated_admin', ['elevated_admin']), true);
  await assert.rejects(() => activate('elevated_admin', ['admin']));
});

test('RolesGuard denies ordinary users elevated routes', async () => {
  await assert.rejects(() => activate('user', ['elevated_admin']));
});
