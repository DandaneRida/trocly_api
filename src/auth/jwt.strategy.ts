import {
  ForbiddenException,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { DataSource } from 'typeorm';
import { getJwtSecret } from '../common/security.util';

/**
 * Passport JWT strategy enforcing strict token expiration and live database
 * verification of account status (`is_active`) and role on every request.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(@Optional() private readonly dataSource?: DataSource) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: getJwtSecret(),
    });
  }

  /**
   * Validates the decoded JWT payload and rejects temporary onboarding tokens
   * as well as suspended user accounts.
   *
   * @param payload Decoded JWT claims.
   * @returns Normalized request user context `{ sub, role, email }`.
   * @throws UnauthorizedException when the token is malformed or incomplete.
   * @throws ForbiddenException when the user account has been suspended.
   */
  async validate(payload: any) {
    if (!payload || !payload.sub) {
      throw new UnauthorizedException('Token invalide');
    }
    // Reject ephemeral onboarding tokens until profile completion succeeds
    if (payload.pendingProfile) {
      throw new UnauthorizedException(
        'Veuillez compléter votre profil avant de publier.',
      );
    }

    let role = payload.role || 'user';

    // Always verify DB active status & current role for UUID user accounts
    if (
      this.dataSource &&
      typeof payload.sub === 'string' &&
      /^[0-9a-f-]{36}$/i.test(payload.sub)
    ) {
      const rows = await this.dataSource
        .query(`SELECT role, is_active FROM users WHERE id = $1 LIMIT 1`, [
          payload.sub,
        ])
        .catch(() => null);
      if (Array.isArray(rows) && rows.length > 0) {
        if (rows[0].is_active === false) {
          throw new ForbiddenException(
            'Votre compte a été suspendu par un administrateur.',
          );
        }
        if (rows[0].role) {
          role = rows[0].role;
        }
      }
    }

    return {
      sub: payload.sub,
      role,
      email: payload.email,
    };
  }
}
