import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * Role-based access control guard restricting endpoints to active Trocly administrators.
 * Always re-checks `users.role` and `users.is_active` in PostgreSQL for UUID accounts
 * so demoted or suspended admins lose access immediately without waiting for JWT expiry.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Optional() private readonly dataSource?: DataSource) { }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const user = req?.user;
    if (!user || !user.sub) {
      throw new ForbiddenException('Accès réservé aux administrateurs Trocly.');
    }

    // Env-based super_admin session (only valid when env credentials exist or non-UUID super_admin token)
    if (
      user.sub === 'trocly-admin' &&
      (user.role === 'admin' || user.role === 'super_admin')
    ) {
      return true;
    }

    // Always verify live DB role and active status for UUID accounts so demoted/suspended admins lose access immediately
    if (
      this.dataSource &&
      typeof user.sub === 'string' &&
      /^[0-9a-f-]{36}$/i.test(user.sub)
    ) {
      try {
        const rows = await this.dataSource.query(
          `SELECT role, is_active FROM users WHERE id = $1 LIMIT 1`,
          [user.sub],
        );
        if (
          rows?.[0] &&
          rows[0].is_active !== false &&
          (rows[0].role === 'admin' || rows[0].role === 'super_admin')
        ) {
          user.role = rows[0].role;
          return true;
        }
        throw new ForbiddenException(
          'Accès réservé aux administrateurs Trocly.',
        );
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
        throw new ForbiddenException(
          'Accès réservé aux administrateurs Trocly.',
        );
      }
    }

    // Unit-test / no-DataSource fallback
    if (
      !this.dataSource &&
      (user.role === 'admin' || user.role === 'super_admin')
    ) {
      return true;
    }

    throw new ForbiddenException('Accès réservé aux administrateurs Trocly.');
  }
}
