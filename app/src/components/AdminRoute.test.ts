import { describe, expect, it } from 'vitest';
import { canAccessAdminRoute, canSeeAdminNavigation } from './adminRouteAccess';

describe('canAccessAdminRoute', () => {
  it('allows server-verified Super Admin with an ordinary profile role', () => {
    expect(canAccessAdminRoute({ isAuthenticated: true, hasProfile: true, isSuperAdmin: true, hasError: false, role: 'user' })).toBe(true);
  });

  it('does not trust a superadmin profile role without server verification', () => {
    expect(canAccessAdminRoute({ isAuthenticated: true, hasProfile: true, isSuperAdmin: false, hasError: false, role: 'superadmin' })).toBe(false);
  });

  it('shows admin navigation to a server-verified Super Admin with a user profile', () => {
    expect(canSeeAdminNavigation(true, 'user')).toBe(true);
    expect(canSeeAdminNavigation(false, 'user')).toBe(false);
  });

  it('shows navigation to Elevated Admin but not a legacy admin profile', () => {
    expect(canSeeAdminNavigation(false, 'admin')).toBe(false);
    expect(canSeeAdminNavigation(false, 'elevated_admin')).toBe(true);
  });

  it('allows authenticated elevated admins with a verified profile', () => {
    expect(canAccessAdminRoute({ isAuthenticated: true, hasProfile: true, isSuperAdmin: false, hasError: false, role: 'elevated_admin' })).toBe(true);
  });

  it('denies ordinary users and users without a profile', () => {
    expect(canAccessAdminRoute({ isAuthenticated: true, hasProfile: true, isSuperAdmin: false, hasError: false, role: 'user' })).toBe(false);
    expect(canAccessAdminRoute({ isAuthenticated: true, hasProfile: false, isSuperAdmin: false, hasError: false, role: 'admin' })).toBe(false);
  });

  it('fails closed when unauthenticated or the server authorization query errors', () => {
    expect(canAccessAdminRoute({ isAuthenticated: false, hasProfile: true, isSuperAdmin: true, hasError: false, role: 'user' })).toBe(false);
    expect(canAccessAdminRoute({ isAuthenticated: true, hasProfile: true, isSuperAdmin: true, hasError: true, role: 'user' })).toBe(false);
  });
});
