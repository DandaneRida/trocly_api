import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RedisService } from '../redis.service';

export interface RateLimitOptions {
  limit: number;
  ttlMs: number;
}

export const RATE_LIMIT_KEY = 'trocly_rate_limit';
export const RateLimit = (limit: number, ttlMs = 60_000) =>
  SetMetadata(RATE_LIMIT_KEY, { limit, ttlMs } as RateLimitOptions);

/**
 * Native ESM Sliding-Window Rate Limiter Guard (NestJS 12 compatible)
 * Uses Redis sorted sets when configured for multi-instance deployments,
 * with transparent in-memory fallback when Redis is absent.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly redis?: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const opts = this.reflector.getAllAndOverride<RateLimitOptions>(
      RATE_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    ) ?? { limit: 120, ttlMs: 60_000 };

    const req = context.switchToHttp().getRequest();
    // Rely on Express req.ip (configured with trust proxy) rather than directly trusting spoofable client X-Forwarded-For
    const ip = (req?.ip || req?.socket?.remoteAddress || 'unknown').toString().trim();
    const route = req?.route?.path || req?.url || 'global';
    const rawPhone =
      typeof req?.body?.phoneNumber === 'string'
        ? req.body.phoneNumber.replace(/\D/g, '')
        : '';

    const now = Date.now();
    const windowStart = now - opts.ttlMs;

    // Enforce independent IP bucket AND (when present) normalized phone bucket so rotating phone numbers cannot bypass IP limits
    const keysToCheck = [`ip:${ip}:${route}`];
    if (rawPhone) {
      keysToCheck.push(`phone:${rawPhone}:${route}`);
    }

    for (const key of keysToCheck) {
      if (this.redis?.isReady) {
        const redisRes = await this.redis.slidingWindowHit(
          key,
          opts.limit,
          opts.ttlMs,
        );
        if (redisRes !== null) {
          if (!redisRes.allowed) {
            throw new HttpException(
              'Trop de requêtes. Veuillez patienter une minute avant de réessayer.',
              HttpStatus.TOO_MANY_REQUESTS,
            );
          }
          continue;
        }
      }

      const prev = (this.hits.get(key) || []).filter((ts) => ts > windowStart);
      if (prev.length >= opts.limit) {
        throw new HttpException(
          'Trop de requêtes. Veuillez patienter une minute avant de réessayer.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      prev.push(now);
      this.hits.set(key, prev);
    }

    // Periodic lightweight cleanup to bound memory
    if (this.hits.size > 5000) {
      for (const [k, timestamps] of this.hits.entries()) {
        if (timestamps.every((ts) => ts <= windowStart)) {
          this.hits.delete(k);
        }
      }
    }

    return true;
  }
}
