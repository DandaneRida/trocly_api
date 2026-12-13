export interface TrustScoreInput {
  whatsappVerified: boolean;
  completedExchanges: number;
  averageRating: number;
  totalReviews: number;
}

/**
 * Score points: base 40, WhatsApp verification 15, exchanges up to 30,
 * and visible reviews up to 15.
 */
export function calculateTrustScore(input: TrustScoreInput): number {
  const completedExchanges = Number.isFinite(input.completedExchanges)
    ? Math.max(0, Math.floor(input.completedExchanges))
    : 0;
  const totalReviews = Number.isFinite(input.totalReviews)
    ? Math.max(0, Math.floor(input.totalReviews))
    : 0;
  const averageRating = Number.isFinite(input.averageRating)
    ? Math.min(5, Math.max(0, input.averageRating))
    : 0;
  const exchangePoints = Math.min(completedExchanges, 6) * 5;
  const reviewPoints = totalReviews > 0 ? (averageRating / 5) * 15 : 0;

  return Math.min(
    100,
    Math.round(
      40 + (input.whatsappVerified ? 15 : 0) + exchangePoints + reviewPoints,
    ),
  );
}
