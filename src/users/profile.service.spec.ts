import { jest } from '@jest/globals';
import { ListingStatus } from '../listings/listing.entity';
import { ProfileService } from './profile.service';

describe('ProfileService trust score', () => {
  it('matches review statistics and counts reviews visible after seven days', async () => {
    const userRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'user-1',
        displayName: 'Salma',
        whatsappVerified: true,
        city: { name: 'Meknès' },
        createdAt: new Date(),
      }),
    };
    const listingRepo = {
      find: jest.fn().mockResolvedValue([
        {
          status: ListingStatus.ACTIVE,
          city: { name: 'Meknès' },
          photos: [],
        },
      ]),
    };
    const reviewRepo = {
      find: jest.fn().mockResolvedValue([
        {
          rating: 4,
          isRevealed: true,
          createdAt: new Date(),
          reviewer: { displayName: 'Yassine' },
        },
        {
          rating: 5,
          isRevealed: false,
          createdAt: new Date(),
          reviewer: { displayName: 'Amine' },
        },
        {
          rating: 2,
          isRevealed: false,
          createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
          reviewer: { displayName: 'Nadia' },
        },
      ]),
    };
    const cityRepo = {};
    const meetingRepo = { count: jest.fn().mockResolvedValue(3) };
    const service = new ProfileService(
      userRepo as any,
      listingRepo as any,
      reviewRepo as any,
      cityRepo as any,
      meetingRepo as any,
      undefined,
    );

    const profile = await service.getPublicProfile('user-1');

    expect(profile.trustScore).toBe(79);
    expect(profile.stats.exchangesCompleted).toBe(3);
    expect(profile.stats.totalReviews).toBe(2);
    expect(profile.reviews).toHaveLength(2);
  });
});
