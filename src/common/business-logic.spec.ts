import { jest } from '@jest/globals';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { CyclesService } from '../cycles/cycles.service';
import { ListingsService } from '../listings/listings.service';
import { ListingStatus } from '../listings/listing.entity';
import { ReviewsService } from '../reviews/reviews.service';
import { MeetingsService } from '../meetings/meetings.service';
import { RateLimitGuard } from './guards/rate-limit.guard';
import {
  normalizeMoroccanPhoneDigits,
  toCanonicalMoroccanPhone,
} from './morocco.util';
import { computeTrustScore, getEcoFactor } from './trust-score.util';

describe('Stage 3 & 6 Business Logic, Transactions & Rate-Limiting', () => {
  describe('CyclesService — No Unilateral 3-Way Completion', () => {
    it('forbids completeCycle when fewer than 3 distinct QR scans exist', async () => {
      const mockCycleRepo = {
        findOne: jest.fn(async () => ({
          id: 'cyc-1',
          userA: { id: 'uA' },
          userB: { id: 'uB' },
          userC: { id: 'uC' },
          status: 'accepted',
          messages: [
            { type: 'qr_scan', senderId: 'uA' },
            { type: 'qr_scan', senderId: 'uB' },
          ],
        })),
      } as any;

      const svc = new CyclesService(
        mockCycleRepo,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(svc.completeCycle('cyc-1', 'uA')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('ListingsService — Owner Self-Approval & EXCHANGED Forgery Guard', () => {
    it('blocks non-admin owner from changing pending_review -> active or forging exchanged', async () => {
      const mockListingRepo = {
        findOne: jest.fn(async () => ({
          id: 'l-1',
          status: ListingStatus.PENDING_REVIEW,
          user: { id: 'owner-1' },
        })),
        save: jest.fn(async (x) => x),
      } as any;

      const svc = new ListingsService(
        mockListingRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        svc.changeListingStatus('l-1', 'owner-1', ListingStatus.ACTIVE),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        svc.changeListingStatus('l-1', 'owner-1', ListingStatus.EXCHANGED),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('ReviewsService — Integer Rating & Unified Trust Score', () => {
    it('rejects non-integer and out-of-range ratings', async () => {
      const svc = new ReviewsService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        svc.createReview('m-1', 'u-1', { rating: 4.5 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        svc.createReview('m-1', 'u-1', { rating: 6 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        svc.createReview('m-1', 'u-1', { rating: 0 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('computes unified trust score and normalized eco factor', () => {
      expect(
        computeTrustScore({
          whatsappVerified: true,
          averageRating: 5,
          totalReviews: 10,
          completedExchanges: 6,
        }),
      ).toBe(100);
      expect(
        computeTrustScore({
          whatsappVerified: false,
          averageRating: 0,
          totalReviews: 0,
          completedExchanges: 0,
        }),
      ).toBe(40);
      expect(getEcoFactor('Électronique').co2).toBe(40);
      expect(getEcoFactor('electronique').co2).toBe(40);
      expect(getEcoFactor('Véhicules').co2).toBe(120);
    });
  });

  describe('MeetingsService — Orphan Offer & Past Date Validation', () => {
    it('rejects proposing a meeting for a non-existent offer', async () => {
      const mockOfferRepo = {
        findOne: jest.fn(async () => null),
      } as any;
      const svc = new MeetingsService(
        {} as any,
        mockOfferRepo,
        {} as any,
        {} as any,
      );

      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await expect(
        svc.createMeeting(
          'missing-offer',
          'u-1',
          'Gare Rabat Agdal',
          tomorrow,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects proposing a meeting in the past', async () => {
      const mockOfferRepo = {
        findOne: jest.fn(async () => ({
          id: 'offer-1',
          status: 'accepted',
          initiator: { id: 'u-1' },
          responder: { id: 'u-2' },
        })),
      } as any;
      const svc = new MeetingsService(
        {} as any,
        mockOfferRepo,
        {} as any,
        {} as any,
      );

      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      await expect(
        svc.createMeeting(
          'offer-1',
          'u-1',
          'Gare Rabat Agdal',
          yesterday,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('RateLimitGuard — Independent IP & Phone Buckets + Redis Integration', () => {
    const makeCtx = (ip: string, phoneNumber?: string) =>
      ({
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({
            ip,
            route: { path: '/auth/send-otp' },
            body: phoneNumber ? { phoneNumber } : {},
          }),
        }),
      }) as any;

    it('blocks IP even when attacker rotates phone numbers', async () => {
      const reflector = {
        getAllAndOverride: jest.fn(() => ({ limit: 2, ttlMs: 60_000 })),
      } as any;
      const guard = new RateLimitGuard(reflector);

      await expect(guard.canActivate(makeCtx('1.2.3.4', '0600000001'))).resolves.toBe(true);
      await expect(guard.canActivate(makeCtx('1.2.3.4', '0600000002'))).resolves.toBe(true);
      await expect(guard.canActivate(makeCtx('1.2.3.4', '0600000003'))).rejects.toThrow(
        HttpException,
      );
    });

    it('delegates to RedisService when connected', async () => {
      const reflector = {
        getAllAndOverride: jest.fn(() => ({ limit: 5, ttlMs: 60_000 })),
      } as any;
      const mockRedis = {
        isReady: true,
        slidingWindowHit: jest.fn(async () => ({ allowed: false, count: 5 })),
      } as any;
      const guard = new RateLimitGuard(reflector, mockRedis);

      await expect(guard.canActivate(makeCtx('9.9.9.9'))).rejects.toThrow(
        HttpException,
      );
      expect(mockRedis.slidingWindowHit).toHaveBeenCalledTimes(1);
    });
  });

  describe('Moroccan Phone Normalization Utility', () => {
    it('normalizes 06, 6, +2126, 002127 formats identically', () => {
      expect(normalizeMoroccanPhoneDigits('06 12 34 56 78')).toBe('212612345678');
      expect(normalizeMoroccanPhoneDigits('612345678')).toBe('212612345678');
      expect(normalizeMoroccanPhoneDigits('+212612345678')).toBe('212612345678');
      expect(toCanonicalMoroccanPhone('00212712345678')).toBe('+212712345678');
    });
  });
});
