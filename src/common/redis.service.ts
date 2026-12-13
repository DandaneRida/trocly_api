import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import Redis from 'ioredis';

/**
 * Optional Redis client (backed by ioredis) for distributed rate limiting & OTP state.
 * Only connects when REDIS_URL / BULL_REDIS_URL or a non-local REDIS_HOST (or REDIS_ENABLED=true)
 * is configured; degrades gracefully to in-memory stores when Redis is unavailable.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;
  private ready = false;

  get isReady(): boolean {
    return this.ready && this.client !== null;
  }

  getClient(): Redis | null {
    return this.isReady ? this.client : null;
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;

    const redisUrl = (
      process.env.REDIS_URL ||
      process.env.BULL_REDIS_URL ||
      ''
    ).trim();
    const redisHost = (process.env.REDIS_HOST || '').trim();
    const explicitlyEnabled = process.env.REDIS_ENABLED === 'true';

    const hasRemoteUrl =
      Boolean(redisUrl) &&
      !redisUrl.includes('localhost') &&
      !redisUrl.includes('127.0.0.1');
    const hasRemoteHost =
      Boolean(redisHost) &&
      redisHost !== 'localhost' &&
      redisHost !== '127.0.0.1';

    if (!hasRemoteUrl && !hasRemoteHost && !explicitlyEnabled) {
      this.logger.log(
        'No external Redis configured — running with in-memory fallback stores.',
      );
      return;
    }

    try {
      const commonOpts = {
        lazyConnect: true,
        maxRetriesPerRequest: 2,
        enableReadyCheck: true,
        connectTimeout: 4000,
        retryStrategy: (times: number) => (times <= 3 ? times * 500 : null),
      };

      this.client = redisUrl
        ? new Redis(redisUrl, commonOpts)
        : new Redis({
            host: redisHost || '127.0.0.1',
            port: Number(process.env.REDIS_PORT || 6379),
            password: process.env.REDIS_PASSWORD || undefined,
            ...commonOpts,
          });

      this.client.on('ready', () => {
        this.ready = true;
        this.logger.log('Redis connected and ready for distributed cache & rate limiting.');
      });
      this.client.on('close', () => {
        this.ready = false;
      });
      this.client.on('error', (err) => {
        this.ready = false;
        this.logger.warn(`Redis unavailable (${err?.message || err}); using in-memory fallback.`);
      });

      await this.client.connect();
    } catch (err: any) {
      this.ready = false;
      this.logger.warn(
        `Redis connection skipped (${err?.message || err}); continuing with in-memory fallback.`,
      );
      try {
        this.client?.disconnect();
      } catch {
        // ignore cleanup error
      }
      this.client = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    } finally {
      this.ready = false;
      this.client = null;
    }
  }

  async get(key: string): Promise<string | null> {
    if (!this.isReady || !this.client) return null;
    try {
      return await this.client.get(key);
    } catch {
      return null;
    }
  }

  async set(key: string, value: string, ttlMs: number): Promise<boolean> {
    if (!this.isReady || !this.client) return false;
    try {
      await this.client.set(key, value, 'PX', Math.max(1000, ttlMs));
      return true;
    } catch {
      return false;
    }
  }

  async del(key: string): Promise<boolean> {
    if (!this.isReady || !this.client) return false;
    try {
      await this.client.del(key);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Distributed sliding-window rate limiter using Redis sorted sets.
   * Returns `{ allowed, count }` when Redis is reachable, or `null` when
   * Redis is unavailable (caller falls back to local memory).
   */
  async slidingWindowHit(
    key: string,
    limit: number,
    ttlMs: number,
  ): Promise<{ allowed: boolean; count: number } | null> {
    if (!this.isReady || !this.client) return null;
    try {
      const now = Date.now();
      const windowStart = now - ttlMs;
      const member = `${now}-${Math.random().toString(36).slice(2, 10)}`;
      const redisKey = `rl:${key}`;

      const pipeline = this.client.multi();
      pipeline.zremrangebyscore(redisKey, 0, windowStart);
      pipeline.zcard(redisKey);
      pipeline.zadd(redisKey, now, member);
      pipeline.pexpire(redisKey, ttlMs);
      const results = await pipeline.exec();
      if (!results || !results[1]) return null;

      const currentCount = Number(results[1][1] ?? 0);
      if (currentCount >= limit) {
        await this.client.zrem(redisKey, member).catch(() => {});
        return { allowed: false, count: currentCount };
      }
      return { allowed: true, count: currentCount + 1 };
    } catch {
      return null;
    }
  }
}
