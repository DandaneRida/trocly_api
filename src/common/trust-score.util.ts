import { calculateTrustScore, TrustScoreInput } from '../users/trust-score';

/**
 * Unified trust score calculation delegated to `src/users/trust-score.ts`
 * (base 40 + 15 WhatsApp verification + up to 30 completed exchanges + up to 15 reviews).
 */
export function computeTrustScore(params: TrustScoreInput): number {
  return calculateTrustScore(params);
}

/**
 * Accent-insensitive ecological impact lookup table (kg CO2 and kg waste avoided per bartered item).
 */
const NORMALIZED_ECO_FACTORS: Record<string, { co2: number; waste: number }> = {
  vetements: { co2: 8, waste: 0.6 },
  electronique: { co2: 40, waste: 1.5 },
  maison: { co2: 15, waste: 4 },
  vehicules: { co2: 120, waste: 15 },
  sport: { co2: 12, waste: 2 },
  livres: { co2: 2, waste: 0.5 },
  bricolage: { co2: 10, waste: 3 },
};

/**
 * Resolves estimated CO2 (kg) and waste (kg) savings for a given listing category.
 * Handles accents and casing differences consistently across French/ASCII category names.
 */
export function getEcoFactor(category?: string | null): {
  co2: number;
  waste: number;
} {
  const key = (category || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
  return NORMALIZED_ECO_FACTORS[key] || { co2: 10, waste: 2 };
}
