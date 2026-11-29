import { jest } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { ContentModerationService } from './content-moderation.service';
import { OptimalMeetingService } from '../meetings/optimal-meeting.service';
import { ExternalChatService } from '../messages/external-chat.service';
import { WishlistsService } from '../wishlists/wishlists.service';

describe('New Platform Features (LLM Moderation, Optimal Meeting, External Chat, DB Wishlists)', () => {
  describe('1. LLM Content Moderation', () => {
    const mod = new ContentModerationService();

    it('blocks illegal drugs and weapons in French, English, and Arabic', async () => {
      await expect(
        mod.assertContentSafe({
          title: 'Vente de cannabis et zatla pure',
          category: 'Autre',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        mod.assertContentSafe({
          title: 'Pistolet Glock 9mm avec munitions',
          category: 'Sport',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        mod.assertContentSafe({
          title: 'مسدس وذخيرة حية للتبادل',
          category: 'Autre',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('allows normal everyday barter items cleanly', async () => {
      const verdict = await mod.assertContentSafe({
        title: 'Veste en jean Levi’s taille M',
        description: 'Très bon état, portée deux fois, échange contre baskets.',
        category: 'Vêtements',
        wishes: ['Baskets Nike 42', 'Sac à dos'],
      });
      expect(verdict.safe).toBe(true);
    });
  });

  describe('2. Optimal Equidistant Safe Meeting Point', () => {
    it('suggests Aïn Taoujdate midpoint station between Meknès and Fès users', async () => {
      const mockOfferRepo = {
        findOne: jest.fn(async () => ({
          id: 'offer-1',
          initiator: { id: 'u1', displayName: 'Yassine', city: { name: 'Meknès' } },
          responder: { id: 'u2', displayName: 'Salma', city: { name: 'Fès' } },
          items: [],
        })),
      } as any;
      const mockUserRepo = { findOne: jest.fn(async () => null) } as any;

      const svc = new OptimalMeetingService(mockOfferRepo, mockUserRepo);
      const res = await svc.suggestOptimalPoints({
        requesterId: 'u1',
        offerId: 'offer-1',
      });

      expect(res.directDistanceKm).toBeGreaterThan(40);
      expect(res.optimalSpot).toBeDefined();
      expect(res.optimalSpot!.name).toContain('Aïn Taoujdate');
      expect(res.optimalSpot!.equidistancePercent).toBeGreaterThanOrEqual(75);
    });

    it('suggests Mohammédia / Bouznika equidistant station between Rabat and Casablanca', async () => {
      const mockOfferRepo = {
        findOne: jest.fn(async () => ({
          id: 'offer-2',
          initiator: { id: 'u1', displayName: 'Amine', city: { name: 'Rabat' } },
          responder: { id: 'u2', displayName: 'Nadia', city: { name: 'Casablanca' } },
          items: [],
        })),
      } as any;
      const mockUserRepo = { findOne: jest.fn(async () => null) } as any;

      const svc = new OptimalMeetingService(mockOfferRepo, mockUserRepo);
      const res = await svc.suggestOptimalPoints({
        requesterId: 'u1',
        offerId: 'offer-2',
      });

      expect(['Mohammédia', 'Bouznika']).toContain(res.optimalSpot!.city);
    });
  });

  describe('3. External Real-Time Chat (Zero Primary DB Storage)', () => {
    it('stores and streams messages via external provider with primaryDbStorage = false', async () => {
      const extChat = new ExternalChatService();
      expect(extChat.getProviderInfo().primaryDbStorage).toBe(false);

      const sent = await extChat.sendMessage({
        offerId: 'offer-xyz',
        senderId: 'u1',
        senderName: 'Yassine',
        content: 'Bonjour, on se retrouve à la gare ?',
      });
      expect(sent.id).toBeTruthy();
      expect(extChat.getUnreadRoomCount('offer-xyz', 'u2')).toBe(1);

      const history = await extChat.getMessages('offer-xyz');
      expect(history).toHaveLength(1);
      expect(history[0].content).toContain('gare');

      await extChat.markRoomRead('offer-xyz', 'u2');
      expect(extChat.getUnreadRoomCount('offer-xyz', 'u2')).toBe(0);
    });
  });

  describe('4. DB-Backed Wishlist & Personalized Recommendation Engine', () => {
    it('ranks listings matching published DB wishlists and reciprocal barter wishes highest', async () => {
      const mockWishlistRepo = {
        find: jest.fn(async ({ where }: any) => {
          if (where?.userId === 'u-me') {
            return [
              {
                id: 'w1',
                userId: 'u-me',
                title: 'Casque Sony Bluetooth',
                category: 'Électronique',
                keywords: ['casque', 'sony', 'bluetooth'],
                priority: 3,
                isActive: true,
              },
            ];
          }
          return [
            {
              id: 'w2',
              userId: 'u-seller-match',
              title: 'Vélo VTT Rockrider',
              keywords: ['velo', 'vtt', 'rockrider'],
              priority: 2,
              isActive: true,
            },
          ];
        }),
      } as any;

      const mockListingRepo = {
        find: jest.fn(async ({ where }: any) => {
          if (where?.user?.id === 'u-me') {
            return [
              {
                id: 'my-bike',
                title: 'Vélo VTT Rockrider 520',
                category: 'Sport',
                description: 'Super état',
                city: { id: 1, name: 'Meknès' },
              },
            ];
          }
          return [
            {
              id: 'cand-unrelated',
              title: 'Roman policier',
              category: 'Livres',
              condition: 'bon',
              description: 'Livre de poche',
              user: { id: 'u-other' },
              city: { id: 4, name: 'Casablanca' },
              attributes: {},
            },
            {
              id: 'cand-sony',
              title: 'Casque Sony WH-1000XM4 Bluetooth',
              category: 'Électronique',
              condition: 'tres_bon',
              description: 'Réduction de bruit active',
              user: { id: 'u-seller-match' },
              city: { id: 1, name: 'Meknès' },
              attributes: {},
            },
          ];
        }),
      } as any;

      const mockFavRepo = { find: jest.fn(async () => []) } as any;
      const mockUserRepo = {
        findOne: jest.fn(async () => ({ id: 'u-me', city: { id: 1, name: 'Meknès' } })),
      } as any;

      const wishSvc = new WishlistsService(
        mockWishlistRepo,
        mockListingRepo,
        mockFavRepo,
        mockUserRepo,
      );

      const recs = await wishSvc.getRecommendationsForUser('u-me', 5);
      expect(recs).toHaveLength(2);
      expect(recs[0].id).toBe('cand-sony');
      expect(recs[0].matchScore).toBeGreaterThan(85);
      expect(recs[0].matchReason).toContain('Double coïncidence');
    });
  });
});
