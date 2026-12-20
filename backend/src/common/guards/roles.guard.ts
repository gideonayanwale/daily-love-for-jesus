import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
  Inject,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export const ROLES_KEY = 'roles';
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('User is not authenticated');
    }

    // Global authority comes only from the configured, verified Super Admin identity.
    // Super Admin bypasses platform admin tiers, but not unrelated group-role requirements.
    const requiresPlatformAdmin = requiredRoles.some((role) => ['admin', 'superadmin', 'elevated_admin'].includes(role));
    if (request.isSuperAdmin === true && requiresPlatformAdmin) return true;
    // Legacy profile values admin/superadmin never grant authority.
    const hasRole = !['admin', 'superadmin'].includes(user.role) && requiredRoles.includes(user.role);
    if (!hasRole) {
      throw new ForbiddenException(`Requires one of roles: [${requiredRoles.join(', ')}]`);
    }

    return true;
  }
}
