import { Injectable, Logger } from '@nestjs/common';

const STATIC_DICTIONARY: Record<string, string> = {
  // Categories
  vêtements: 'ملابس',
  vetements: 'ملابس',
  électronique: 'إلكترونيات',
  electronique: 'إلكترونيات',
  maison: 'منزل',
  sport: 'رياضة',
  livres: 'كتب',
  bricolage: 'أدوات',
  autre: 'أخرى',
  // Conditions
  neuf: 'جديد',
  bon: 'حالة جيدة',
  'très bon état': 'حالة جيدة جداً',
  'bon état': 'حالة جيدة',
  correct: 'حالة مقبولة',
  // Moroccan cities
  meknès: 'مكناس',
  meknes: 'مكناس',
  fès: 'فاس',
  fes: 'فاس',
  rabat: 'الرباط',
  casablanca: 'الدار البيضاء',
  marrakech: 'مراكش',
  tanger: 'طنجة',
  agadir: 'أكادير',
  oujda: 'وجدة',
  kénitra: 'القنيطرة',
  kenitra: 'القنيطرة',
  tétouan: 'تطوان',
  tetouan: 'تطوان',
};

@Injectable()
export class TranslationService {
  private readonly logger = new Logger(TranslationService.name);
  private readonly cache = new Map<string, string>();
  private readonly MAX_CACHE_SIZE = 2000;

  private setCache(key: string, value: string) {
    if (this.cache.size >= this.MAX_CACHE_SIZE) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, value);
  }

  isAlreadyArabic(text?: string | null): boolean {
    if (!text) return false;
    const arabicChars = (text.match(/[\u0600-\u06FF]/g) || []).length;
    const latinChars = (text.match(/[A-Za-zÀ-ÿ]/g) || []).length;
    return arabicChars > 0 && arabicChars >= latinChars;
  }

  /**
   * Translates French/English text to Arabic using a fast local glossary
   * + free Google Translate gtx / MyMemory endpoints with strict timeouts.
   * Never throws; returns original text if offline or rate-limited.
   */
  async translateToArabic(text?: string | null): Promise<string> {
    const clean = (text || '').trim();
    if (!clean) return '';
    if (this.isAlreadyArabic(clean)) return clean;

    const lower = clean.toLowerCase();
    if (STATIC_DICTIONARY[lower]) {
      return STATIC_DICTIONARY[lower];
    }

    const cached = this.cache.get(clean);
    if (cached) return cached;

    // Skip external network calls during unit tests
    if (process.env.JEST_WORKER_ID && /^\d+$/.test(process.env.JEST_WORKER_ID)) {
      return clean;
    }

    // 1. Free Google Translate public endpoint (fast & accurate FR -> AR)
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ar&dt=t&q=${encodeURIComponent(clean)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        const data: any = await res.json();
        if (Array.isArray(data?.[0])) {
          const translated = data[0]
            .map((part: any) => (Array.isArray(part) ? part[0] : ''))
            .join('')
            .trim();
          if (translated && this.isAlreadyArabic(translated)) {
            this.setCache(clean, translated);
            return translated;
          }
        }
      }
    } catch {
      // Fallback to MyMemory below
    }

    // 2. Fallback: Free MyMemory Translation API
    try {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean.slice(0, 480))}&langpair=fr|ar`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        const data: any = await res.json();
        const translated = (data?.responseData?.translatedText || '').trim();
        if (
          translated &&
          !translated.toUpperCase().includes('MYMEMORY WARNING') &&
          this.isAlreadyArabic(translated)
        ) {
          this.setCache(clean, translated);
          return translated;
        }
      }
    } catch (err: any) {
      this.logger.debug(`Translation skipped: ${err?.message || err}`);
    }

    return clean;
  }

  async translateListingFields(input: {
    title?: string | null;
    description?: string | null;
    wishes?: string[] | null;
  }): Promise<{
    titleAr: string;
    descriptionAr: string;
    wishesAr: string[];
  }> {
    const [titleAr, descriptionAr] = await Promise.all([
      this.translateToArabic(input.title),
      this.translateToArabic(input.description),
    ]);

    const wishesList = Array.isArray(input.wishes)
      ? input.wishes.map((w) => String(w || '').trim()).filter(Boolean)
      : [];

    const wishesAr =
      wishesList.length > 0
        ? await Promise.all(wishesList.map((w) => this.translateToArabic(w)))
        : [];

    return { titleAr, descriptionAr, wishesAr };
  }
}
