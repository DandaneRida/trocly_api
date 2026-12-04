import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Optional() private readonly dataSource?: DataSource) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const user = req?.user;
    if (!user || !user.sub) {
      throw new ForbiddenException('Accès réservé aux administrateurs Trocly.');
    }

    if (
      user.role === 'admin' ||
      user.role === 'super_admin' ||
      user.sub === 'trocly-admin'
    ) {
      return true;
    }

    // Fallback for tokens issued before role claim was persisted or recently promoted DB admins
    if (
      this.dataSource &&
      typeof user.sub === 'string' &&
      /^[0-9a-f-]{36}$/i.test(user.sub)
    ) {
      try {
        const rows = await this.dataSource.query(
          `SELECT role FROM users WHERE id = $1 AND is_active = true LIMIT 1`,
          [user.sub],
        );
        if (rows?.[0]?.role === 'admin' || rows?.[0]?.role === 'super_admin') {
          user.role = rows[0].role;
          return true;
        }
      } catch {
        // Ignore DB lookup errors and reject below
      }
    }

    throw new ForbiddenException('Accès réservé aux administrateurs Trocly.');
  }
}
