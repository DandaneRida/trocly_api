import { calculateTrustScore } from './trust-score';

describe('calculateTrustScore', () => {
  it('starts at 40 and awards no review points without reviews', () => {
    expect(
      calculateTrustScore({
        whatsappVerified: false,
        completedExchanges: 0,
        averageRating: 0,
        totalReviews: 0,
      }),
    ).toBe(40);
  });

  it('combines verification, completed exchanges, and visible reviews', () => {
    expect(
      calculateTrustScore({
        whatsappVerified: true,
        completedExchanges: 3,
        averageRating: 4,
        totalReviews: 1,
      }),
    ).toBe(82);
  });

  it('caps exchange points at six exchanges and the total at 100', () => {
    expect(
      calculateTrustScore({
        whatsappVerified: true,
        completedExchanges: 12,
        averageRating: 5,
        totalReviews: 4,
      }),
    ).toBe(100);
  });
});
