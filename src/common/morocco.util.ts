/**
 * Shared Moroccan phone normalization & city coordinate helpers.
 */

export function normalizeMoroccanPhoneDigits(raw: string): string {
  let digits = (raw || '').replace(/\D/g, '');
  if (digits.startsWith('00212')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0') && digits.length === 10) {
    digits = `212${digits.slice(1)}`;
  } else if (digits.length === 9 && /^[5-7]/.test(digits)) {
    digits = `212${digits}`;
  }
  return digits;
}

export function toCanonicalMoroccanPhone(raw: string): string {
  const digits = normalizeMoroccanPhoneDigits(raw);
  return digits ? `+${digits}` : '';
}

export const MOROCCAN_CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  'meknès': { lat: 33.8935, lng: -5.5473 },
  'meknes': { lat: 33.8935, lng: -5.5473 },
  'fès': { lat: 34.0331, lng: -5.0003 },
  'fes': { lat: 34.0331, lng: -5.0003 },
  'rabat': { lat: 34.0209, lng: -6.8416 },
  'casablanca': { lat: 33.5731, lng: -7.5898 },
  'marrakech': { lat: 31.6295, lng: -7.9811 },
  'tanger': { lat: 35.7595, lng: -5.834 },
  'agadir': { lat: 30.4278, lng: -9.5981 },
  'oujda': { lat: 34.6814, lng: -1.9086 },
  'kénitra': { lat: 34.261, lng: -6.5802 },
  'kenitra': { lat: 34.261, lng: -6.5802 },
  'tétouan': { lat: 35.5785, lng: -5.3684 },
  'tetouan': { lat: 35.5785, lng: -5.3684 },
};
