import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Listing, ListingStatus } from './listing.entity';
import { AiChatRequestDto } from './dto/listing.dto';

export type AssistantLanguage = 'darija' | 'ar' | 'fr';

export interface ExtractedBarterIntent {
  transcript: string;
  language: AssistantLanguage;
  intent: 'search_item' | 'search_category' | 'browse_nearby' | 'general_help';
  keywordsFr: string[];
  keywordsAr: string[];
  offeredItem: string;
  category: string;
  gender: 'femme' | 'homme' | 'enfant' | 'unisexe' | '';
  size: string;
  campus: string;
  requestedCity: string;
  nearMe: boolean;
  conversationalReply: string;
  provider: string;
}

const CITY_CENTERS: Record<string, { canonical: string; ar: string; lat: number; lng: number }> = {
  meknes: { canonical: 'Meknès', ar: 'مكناس', lat: 33.8935, lng: -5.5473 },
  'meknès': { canonical: 'Meknès', ar: 'مكناس', lat: 33.8935, lng: -5.5473 },
  'مكناس': { canonical: 'Meknès', ar: 'مكناس', lat: 33.8935, lng: -5.5473 },
  fes: { canonical: 'Fès', ar: 'فاس', lat: 34.0331, lng: -5.0003 },
  'fès': { canonical: 'Fès', ar: 'فاس', lat: 34.0331, lng: -5.0003 },
  'فاس': { canonical: 'Fès', ar: 'فاس', lat: 34.0331, lng: -5.0003 },
  rabat: { canonical: 'Rabat', ar: 'الرباط', lat: 34.0209, lng: -6.8416 },
  'الرباط': { canonical: 'Rabat', ar: 'الرباط', lat: 34.0209, lng: -6.8416 },
  casablanca: { canonical: 'Casablanca', ar: 'الدار البيضاء', lat: 33.5731, lng: -7.5898 },
  casa: { canonical: 'Casablanca', ar: 'الدار البيضاء', lat: 33.5731, lng: -7.5898 },
  'كازا': { canonical: 'Casablanca', ar: 'الدار البيضاء', lat: 33.5731, lng: -7.5898 },
  'الدار البيضاء': { canonical: 'Casablanca', ar: 'الدار البيضاء', lat: 33.5731, lng: -7.5898 },
  marrakech: { canonical: 'Marrakech', ar: 'مراكش', lat: 31.6295, lng: -7.9811 },
  'مراكش': { canonical: 'Marrakech', ar: 'مراكش', lat: 31.6295, lng: -7.9811 },
  tanger: { canonical: 'Tanger', ar: 'طنجة', lat: 35.7595, lng: -5.834 },
  'طنجة': { canonical: 'Tanger', ar: 'طنجة', lat: 35.7595, lng: -5.834 },
  agadir: { canonical: 'Agadir', ar: 'أكادير', lat: 30.4278, lng: -9.5981 },
  'أكادير': { canonical: 'Agadir', ar: 'أكادير', lat: 30.4278, lng: -9.5981 },
  'اكادير': { canonical: 'Agadir', ar: 'أكادير', lat: 30.4278, lng: -9.5981 },
  oujda: { canonical: 'Oujda', ar: 'وجدة', lat: 34.6814, lng: -1.9086 },
  'وجدة': { canonical: 'Oujda', ar: 'وجدة', lat: 34.6814, lng: -1.9086 },
  kenitra: { canonical: 'Kénitra', ar: 'القنيطرة', lat: 34.261, lng: -6.5802 },
  'kénitra': { canonical: 'Kénitra', ar: 'القنيطرة', lat: 34.261, lng: -6.5802 },
  'القنيطرة': { canonical: 'Kénitra', ar: 'القنيطرة', lat: 34.261, lng: -6.5802 },
  tetouan: { canonical: 'Tétouan', ar: 'تطوان', lat: 35.5785, lng: -5.3684 },
  'tétouan': { canonical: 'Tétouan', ar: 'تطوان', lat: 35.5785, lng: -5.3684 },
  'تطوان': { canonical: 'Tétouan', ar: 'تطوان', lat: 35.5785, lng: -5.3684 },
};

/**
 * Strict whole-word synonym table (never matches substrings like "كاسك" inside "كاسكيطة" or "casque" inside "casquette").
 */
const DARIJA_SYNONYMS: Array<{
  wordsFr: string[];
  wordsAr: string[];
}> = [
  { wordsFr: ['casquette', 'kaskita', 'kasketa'], wordsAr: ['كاسكيطة', 'كاسكيط', 'قبعة', 'طاقية'] },
  { wordsFr: ['chaussure', 'basket', 'sneaker', 'sberdila', 'sbardila'], wordsAr: ['سبرديلة', 'حذاء', 'أحذية'] },
  { wordsFr: ['velo', 'vtt', 'bicyclette', 'pikala', 'bikala'], wordsAr: ['بيكالا', 'بشكليت', 'دراجة'] },
  { wordsFr: ['telephone', 'smartphone', 'iphone', 'samsung', 'tilifon', 'telefon'], wordsAr: ['تلفون', 'تيليفون', 'هاتف'] },
  { wordsFr: ['tablette', 'ipad', 'tablit'], wordsAr: ['طابليط', 'لوحة', 'تابلت'] },
  { wordsFr: ['pc', 'ordinateur', 'laptop', 'macbook'], wordsAr: ['بيسي', 'حاسوب'] },
  { wordsFr: ['casque', 'kask', 'ecouteur', 'airpods'], wordsAr: ['كاسك', 'سماعات', 'سماعة'] },
  { wordsFr: ['livre', 'roman', 'manga', 'ktab', 'ktouba'], wordsAr: ['كتاب', 'كتب', 'رواية'] },
  { wordsFr: ['montre', 'smartwatch', 'magana'], wordsAr: ['ساعة', 'مكانة'] },
  { wordsFr: ['sac', 'sak', 'cartable'], wordsAr: ['صاك', 'حقيبة'] },
  { wordsFr: ['veste', 'manteau', 'blouson'], wordsAr: ['جاكيط', 'سترة', 'معطف'] },
  { wordsFr: ['ps4', 'ps5', 'playstation', 'console', 'xbox'], wordsAr: ['بلايستيشن', 'بلاي'] },
  { wordsFr: ['appareil photo', 'camera', 'canon', 'nikon'], wordsAr: ['كاميرا', 'آلة تصوير'] },
];

const CATEGORY_PATTERNS: Array<{ canonical: string; regex: RegExp }> = [
  { canonical: 'Électronique', regex: /(?:^|[^\p{L}])(?:[فبل]?ال|لل|[فبل])?([ée]lectroniques?|tech|إلكترونيات|الكترونيات)(?:$|[^\p{L}])/iu },
  { canonical: 'Vêtements', regex: /(?:^|[^\p{L}])(?:[فبل]?ال|لل|[فبل])?(v[êe]tements?|habits?|ملابس|حوايج)(?:$|[^\p{L}])/iu },
  { canonical: 'Sport', regex: /(?:^|[^\p{L}])(?:[فبل]?ال|لل|[فبل])?(sports?|رياضة)(?:$|[^\p{L}])/iu },
  { canonical: 'Livres', regex: /(?:^|[^\p{L}])(?:[فبل]?ال|لل|[فبل])?(livres?|lecture|كتب)(?:$|[^\p{L}])/iu },
  { canonical: 'Maison', regex: /(?:^|[^\p{L}])(?:[فبل]?ال|لل|[فبل])?(maison|meubles?|منزل|أثاث)(?:$|[^\p{L}])/iu },
  { canonical: 'Bricolage', regex: /(?:^|[^\p{L}])(?:[فبل]?ال|لل|[فبل])?(bricolage|outils?|أدوات)(?:$|[^\p{L}])/iu },
  { canonical: 'Véhicules', regex: /(?:^|[^\p{L}])(?:[فبل]?ال|لل|[فبل])?(v[ée]hicules?|مركبات)(?:$|[^\p{L}])/iu },
];

const STOP_WORDS = new Set([
  'je', 'veux', 'voudrais', 'aimerais', 'troquer', 'trocker', 'troc', 'echanger',
  'echange', 'avec', 'contre', 'une', 'un', 'des', 'les', 'le', 'la', 'mon', 'ma',
  'mes', 'proche', 'proches', 'pres', 'autour', 'moi', 'dans', 'sur', 'cherche',
  'recherche', 'trouver', 'est', 'que', 'qui', 'quoi', 'quels', 'quelles', 'quel',
  'quelle', 'pour', 'montre', 'montrer', 'liste', 'lister', 'disponible', 'disponibles',
  'objet', 'objets', 'annonce', 'annonces', 'ville', 'bghit', 'nbadel', 'ntroki',
  'ntrocki', 'm3a', 'chi', 'qrib', 'qriba', 'qrab', 'liya', 'lia', 'wach', 'kayn',
  'kayna', 'kaynin', 'dyal', 'dial', 'chno', 'ach', 'haja',
  'femme', 'femmes', 'homme', 'hommes', 'enfant', 'enfants', 'unisexe', 'taille', 'pointure',
  'campus', 'universite', 'faculte',
  'بغيت', 'نبدل', 'نتروكي', 'مع', 'شي', 'قريب', 'قريبة', 'قراب', 'ليا', 'مني', 'واش',
  'كاين', 'كاينة', 'كاينين', 'ديال', 'شنو', 'اش', 'حاجة', 'أريد', 'اريد', 'مقايضة',
  'تبادل', 'ابحث', 'أبحث', 'عن', 'في', 'ف', 'اعرض', 'لي', 'هل', 'توجد', 'يوجد', 'حدايا',
  'نساء', 'نسائي', 'بنات', 'رجال', 'رجالي', 'أطفال', 'اطفال', 'مقاس', 'قياس', 'نمرة',
]);

@Injectable()
export class AiBarterAssistantService {
  private readonly logger = new Logger(AiBarterAssistantService.name);

  private readonly geminiModels = [
    'gemini-flash-lite-latest',
    'gemini-flash-latest',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.0-flash',
  ];

  constructor(
    @InjectRepository(Listing) private readonly listingRepo: Repository<Listing>,
  ) {}

  private stripAccents(s: string): string {
    return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  private escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  private normalizeFrWord(raw: string): string {
    const clean = this.stripAccents(raw.toLowerCase().trim());
    if (clean.length > 4 && clean.endsWith('aux')) return clean;
    if (clean.length > 3 && clean.endsWith('s')) return clean.slice(0, -1);
    return clean;
  }

  /**
   * Whole-word French/Latin match (singular or plural -s/-x).
   * Prevents "casque" from matching "casquette", and "cap" from matching "capable".
   */
  matchesWholeWordFr(haystackNorm: string, rawTerm: string): boolean {
    const base = this.normalizeFrWord(rawTerm);
    if (base.length < 2 || !haystackNorm) return false;
    const esc = this.escapeRegex(base);
    const re = new RegExp(`(?:^|[^a-z0-9])${esc}[sx]?(?:$|[^a-z0-9])`, 'i');
    return re.test(haystackNorm);
  }

  /**
   * Whole-word Arabic/Darija match (optional prefixes فـ / بـ / لـ / ال and plural ات).
   * Prevents "كاسك" from matching "كاسكيطة".
   */
  matchesWholeWordAr(haystack: string, rawTerm: string): boolean {
    const clean = rawTerm.trim().replace(/^(ال|لل|بال|فال)/, '');
    if (clean.length < 2 || !haystack) return false;
    const baseNoTa = clean.endsWith('ة') && clean.length > 3 ? clean.slice(0, -1) : clean;
    const escFull = this.escapeRegex(clean);
    const escStem = this.escapeRegex(baseNoTa);
    const pattern =
      baseNoTa !== clean
        ? `(?:${escFull}|${escStem}(?:ة|ات)?)`
        : `(?:${escFull}(?:ة|ات)?)`;
    const re = new RegExp(
      `(?:^|[^\\p{L}\\p{N}])(?:[فبل]?ال|[فبل])?${pattern}(?:$|[^\\p{L}\\p{N}])`,
      'u',
    );
    return re.test(haystack);
  }

  private haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
  }

  private resolveCanonicalCity(raw?: string): string {
    if (!raw) return '';
    const trimmed = raw.trim().toLowerCase();
    if (CITY_CENTERS[trimmed]) return CITY_CENTERS[trimmed].canonical;
    const noAccent = this.stripAccents(trimmed);
    if (CITY_CENTERS[noAccent]) return CITY_CENTERS[noAccent].canonical;
    for (const [key, val] of Object.entries(CITY_CENTERS)) {
      const kNo = this.stripAccents(key);
      if (/[\u0600-\u06FF]/.test(key)) {
        if (this.matchesWholeWordAr(trimmed, key)) return val.canonical;
      } else if (this.matchesWholeWordFr(noAccent, kNo)) {
        return val.canonical;
      }
    }
    return raw.trim();
  }

  private cityLabel(canonicalCity: string, lang: AssistantLanguage): string {
    if (!canonicalCity) return '';
    if (lang === 'fr') return canonicalCity;
    const found = CITY_CENTERS[this.stripAccents(canonicalCity.toLowerCase())];
    return found ? found.ar : canonicalCity;
  }

  detectLanguageFromText(text: string): AssistantLanguage {
    const t = (text || '').trim();
    const darijaMarkers =
      /\b(bghit|nbadel|ntroki|ntrocki|m3a|qrib|qriba|liya|wach|kayn|kayna|ch7al|dial|dyal|fin|kifach|salam\s+khoya|kaskita|sberdila|pikala)\b|(بغيت|نبدل|نتروكي|قريب\s*ليا|قريبة\s*ليا|ديال|واش|كاين|كاينة|فمكناس|فكازا|شنو|عفاك|كاسكيطة|سبرديلة|بيكالا)/i;
    if (darijaMarkers.test(t)) return 'darija';
    if (/[\u0600-\u06FF]/.test(t)) return 'ar';
    return 'fr';
  }

  private expandStrictSynonyms(frList: string[], arList: string[]): { fr: string[]; ar: string[] } {
    const outFr = new Set(frList.map((w) => this.normalizeFrWord(w)).filter((w) => w.length >= 2));
    const outAr = new Set(arList.map((w) => w.trim()).filter((w) => w.length >= 2));

    for (const entry of DARIJA_SYNONYMS) {
      const hitFr = entry.wordsFr.some((syn) =>
        Array.from(outFr).some((k) => this.normalizeFrWord(syn) === k),
      );
      const hitAr = entry.wordsAr.some((syn) =>
        Array.from(outAr).some((k) => this.matchesWholeWordAr(k, syn) || this.matchesWholeWordAr(syn, k)),
      );
      if (hitFr || hitAr) {
        entry.wordsFr.forEach((w) => outFr.add(this.normalizeFrWord(w)));
        entry.wordsAr.forEach((w) => outAr.add(w));
      }
    }
    return {
      fr: Array.from(outFr).slice(0, 8),
      ar: Array.from(outAr).slice(0, 8),
    };
  }

  extractIntentFallback(rawMessage: string): ExtractedBarterIntent {
    const msg = (rawMessage || '').trim();
    const language = this.detectLanguageFromText(msg);
    const noAccentMsg = this.stripAccents(msg.toLowerCase());

    let requestedCity = '';
    for (const [key, info] of Object.entries(CITY_CENTERS)) {
      if (/[\u0600-\u06FF]/.test(key)) {
        if (this.matchesWholeWordAr(msg, key)) {
          requestedCity = info.canonical;
          break;
        }
      } else {
        const kNo = this.stripAccents(key);
        if (
          this.matchesWholeWordFr(noAccentMsg, kNo) ||
          new RegExp(`(?:^|\\s)f${this.escapeRegex(kNo)}(?:$|\\b)`, 'i').test(noAccentMsg)
        ) {
          requestedCity = info.canonical;
          break;
        }
      }
    }

    let detectedCategory = '';
    for (const cat of CATEGORY_PATTERNS) {
      if (cat.regex.test(msg)) {
        detectedCategory = cat.canonical;
        break;
      }
    }

    let detectedGender: ExtractedBarterIntent['gender'] = '';
    if (/(?:^|[^\p{L}])(femmes?|filles?|نساء|نسائي|نسائية|بنات|البنات|العيالات)(?:$|[^\p{L}])/iu.test(msg)) {
      detectedGender = 'femme';
    } else if (/(?:^|[^\p{L}])(hommes?|gar[çc]ons?|رجال|رجالي|رجالية|الرجال)(?:$|[^\p{L}])/iu.test(msg)) {
      detectedGender = 'homme';
    } else if (/(?:^|[^\p{L}])(enfants?|b[ée]b[ée]s?|أطفال|اطفال|الأطفال)(?:$|[^\p{L}])/iu.test(msg)) {
      detectedGender = 'enfant';
    }

    let detectedSize = '';
    const explicitSizeMatch = msg.match(/(?:taille|pointure|size|مقاس|قياس|نمرة)\s*[:=]?\s*(XXS|XS|S|M|L|XL|XXL|3XL|3[5-9]|4[0-6])\b/i);
    const shoeOrMultiSizeMatch = msg.match(/\b(XXS|XS|XL|XXL|3XL|3[6-9]|4[0-5])\b/i);
    if (explicitSizeMatch) {
      detectedSize = explicitSizeMatch[1].toUpperCase();
    } else if (shoeOrMultiSizeMatch) {
      detectedSize = shoeOrMultiSizeMatch[1].toUpperCase();
    }

    let detectedCampus = '';
    const campusMatch = msg.match(/\b(ensam|umi|usmba|um5|uh2|uca|encg|ensa|fst)\b|(لينسام|إنسام)/i);
    if (campusMatch) {
      const rawC = campusMatch[0].toUpperCase();
      detectedCampus = rawC.includes('لينسام') || rawC.includes('إنسام') ? 'ENSAM' : rawC;
    }

    const keywordsFr = new Set<string>();
    const keywordsAr = new Set<string>();

    // Whole-word synonym lookup on message
    for (const syn of DARIJA_SYNONYMS) {
      const hitFr = syn.wordsFr.some((w) => this.matchesWholeWordFr(noAccentMsg, w));
      const hitAr = syn.wordsAr.some((w) => this.matchesWholeWordAr(msg, w));
      if (hitFr || hitAr) {
        syn.wordsFr.forEach((w) => keywordsFr.add(this.normalizeFrWord(w)));
        syn.wordsAr.forEach((w) => keywordsAr.add(w));
      }
    }

    const rawTokens = msg
      .replace(/\u0640/g, '')
      .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2);

    for (const tok of rawTokens) {
      const lowerTok = tok.toLowerCase();
      const normTok = this.stripAccents(lowerTok);
      if (STOP_WORDS.has(lowerTok) || STOP_WORDS.has(normTok)) continue;
      if (detectedSize && tok.toUpperCase() === detectedSize) continue;
      if (detectedCampus && normTok.toUpperCase() === detectedCampus) continue;
      if (CITY_CENTERS[lowerTok] || CITY_CENTERS[normTok]) continue;
      if (/^f[a-z]{3,}$/.test(normTok) && CITY_CENTERS[normTok.slice(1)]) continue;
      if (/^ف[\u0600-\u06FF]{2,}$/.test(tok) && CITY_CENTERS[tok.slice(1)]) continue;
      if (CATEGORY_PATTERNS.some((c) => c.regex.test(tok))) continue;

      if (/[\u0600-\u06FF]/.test(tok)) {
        const strippedPrefix = tok.replace(/^(ال|لل|بال|فال)/, '');
        if (!STOP_WORDS.has(strippedPrefix) && strippedPrefix.length >= 2) {
          keywordsAr.add(strippedPrefix);
        }
      } else if (normTok.length >= 3) {
        keywordsFr.add(this.normalizeFrWord(normTok));
      }
    }

    const expanded = this.expandStrictSynonyms(
      Array.from(keywordsFr),
      Array.from(keywordsAr),
    );

    const nearMe =
      /proche|pr[èe]s|autour|qrib|قريب|بالقرب|حدايا/i.test(msg) || Boolean(requestedCity);

    const hasKeywords = expanded.fr.length > 0 || expanded.ar.length > 0;
    const hasFacetOnly = Boolean(detectedGender || detectedCampus);
    if (!detectedCategory && detectedGender && !hasKeywords) {
      detectedCategory = 'Vêtements';
    }
    const isGreetingOrHelp =
      !hasKeywords &&
      !detectedCategory &&
      !hasFacetOnly &&
      /^(salam|bonjour|salut|hello|مرحبا|السلام|كفاش|comment|aide|help)\b/i.test(msg);

    const intent: ExtractedBarterIntent['intent'] = hasKeywords
      ? 'search_item'
      : detectedCategory || hasFacetOnly
        ? 'search_category'
        : isGreetingOrHelp
          ? 'general_help'
          : 'browse_nearby';

    return {
      transcript: msg,
      language,
      intent,
      keywordsFr: expanded.fr,
      keywordsAr: expanded.ar,
      offeredItem: '',
      category: detectedCategory,
      gender: detectedGender,
      size: detectedSize,
      campus: detectedCampus,
      requestedCity,
      nearMe,
      conversationalReply: '',
      provider: 'multilingual-fallback',
    };
  }

  private async extractIntentWithGemini(dto: AiChatRequestDto): Promise<ExtractedBarterIntent | null> {
    const isJest =
      process.env.JEST_WORKER_ID !== undefined &&
      /^\d+$/.test(process.env.JEST_WORKER_ID);
    if (isJest && process.env.TEST_GEMINI_ASSISTANT !== 'true') {
      return null;
    }

    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!geminiKey) return null;

    const historyLines = Array.isArray(dto.history)
      ? dto.history
          .slice(-6)
          .map((h) => `${h?.role === 'assistant' ? 'Assistant' : 'User'}: ${String(h?.text || '').slice(0, 240)}`)
          .join('\n')
      : '';

    const systemInstruction = [
      'You are "Trocly AI", the precise barter search assistant for Trocly Morocco (100% item-for-item swapping, zero cash prices).',
      'Users speak or write in Moroccan Darija (Arabic script OR Latin/Arabizi like "bghit ntroki m3a casquette"), Modern Standard Arabic, or French — and may also attach a PHOTO of an object they want to find/swap!',
      'If an audio clip is provided, transcribe accurately what the user said into "transcript".',
      'If an image/photo is provided without text, set "transcript" to a short description in the user language (e.g. "📷 Recherche visuelle : baskets Nike"), set intent="search_item", and extract the exact item keywords from the photo!',
      'STRICT EXTRACTION RULES (avoid false positive search matches!):',
      '- "language": "darija" if Moroccan Darija (Arabic or Latin script), "ar" if Modern Standard Arabic, "fr" if French.',
      '- "intent":',
      '  * "search_item" when the user asks for (or sends a photo of) a SPECIFIC product/object (e.g. casquette, vélo, iPhone, casque, robe, baskets).',
      '  * "search_category" ONLY when the user asks for a broad category/gender/campus without a specific object (e.g. "شنو كاين للإلكترونيات؟", "montre-moi les vêtements femme").',
      '  * "browse_nearby" ONLY when asking what is nearby without naming any object or category.',
      '  * "general_help" when greeting or asking how Trocly works.',
      '- "keywordsFr": ONLY exact French nouns for the requested specific object (1 to 3 words max, singular, NO broad hypernyms, NO gender words like "femme"/"homme", NO size tokens, NO neighboring items! Example: for "robe femme taille M", output ONLY ["robe"]; for "casquette"/"كاسكيطة", output ONLY ["casquette"]). Empty [] if intent is not "search_item".',
      '- "keywordsAr": ONLY exact Arabic/Darija nouns for the requested specific object (e.g. ["كاسكيطة", "قبعة"]). Empty [] if intent is not "search_item".',
      '- "offeredItem": item the user explicitly says they OWN and want to give away, else "".',
      '- "category": set ONLY when intent is "search_category" ("Vêtements"|"Électronique"|"Maison"|"Véhicules"|"Sport"|"Livres"|"Bricolage"), else "".',
      '- "gender": "femme"|"homme"|"enfant"|"unisexe"|"" if the user specifies gender (e.g. "ديال الرجال"->"homme", "femme"->"femme").',
      '- "size": clothing or shoe size if specified (e.g. "M", "L", "42"), else "".',
      '- "campus": university/campus code if mentioned (e.g. "ENSAM", "UMI", "USMBA"), else "".',
      '- "requestedCity": canonical Moroccan city name ("Meknès","Fès","Rabat","Casablanca","Marrakech","Tanger","Agadir","Oujda","Kénitra","Tétouan") ONLY if explicitly mentioned by the user, else "".',
      '- "nearMe": true if user asks for items near them or names a city.',
      '- "conversationalReply": helpful 1-2 sentence reply in the user\'s language if intent is "general_help", else "".',
      'Reply ONLY valid JSON: {"transcript":string,"language":"darija"|"ar"|"fr","intent":"search_item"|"search_category"|"browse_nearby"|"general_help","keywordsFr":string[],"keywordsAr":string[],"offeredItem":string,"category":string,"gender":string,"size":string,"campus":string,"requestedCity":string,"nearMe":boolean,"conversationalReply":string}',
    ].join('\n');

    const parts: any[] = [];
    const promptContext = [
      dto.userCity ? `User current city: ${dto.userCity}` : '',
      historyLines ? `Recent conversation:\n${historyLines}` : '',
      dto.message?.trim()
        ? `User message: """${dto.message.trim()}"""`
        : 'User sent a voice message (transcribe and analyze the attached audio).',
    ]
      .filter(Boolean)
      .join('\n\n');

    parts.push({ text: promptContext });

    if (dto.audioBase64) {
      const cleanBase64 = dto.audioBase64.replace(/^data:audio\/[^;]+;base64,/, '').trim();
      parts.push({
        inlineData: {
          mimeType: (dto.audioMimeType || 'audio/wav').trim(),
          data: cleanBase64,
        },
      });
    }

    if (dto.imageBase64) {
      const cleanImg = dto.imageBase64.replace(/^data:image\/[^;]+;base64,/, '').trim();
      parts.push({
        inlineData: {
          mimeType: (dto.imageMimeType || 'image/jpeg').trim(),
          data: cleanImg,
        },
      });
    }

    for (const model of this.geminiModels) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents: [{ role: 'user', parts }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json',
            },
          }),
          signal: AbortSignal.timeout(14000),
        });

        if (!res.ok) {
          const errTxt = await res.text().catch(() => '');
          this.logger.warn(`Gemini AI Assistant (${model}) HTTP ${res.status}: ${errTxt.slice(0, 140)}`);
          continue;
        }

        const data: any = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (!jsonMatch) continue;
        const p = JSON.parse(jsonMatch[0]);

        const lang: AssistantLanguage =
          p.language === 'darija' || p.language === 'ar' || p.language === 'fr'
            ? p.language
            : this.detectLanguageFromText(String(p.transcript || dto.message || ''));

        const rawIntent = p.intent;
        const intent: ExtractedBarterIntent['intent'] =
          rawIntent === 'general_help' ||
          rawIntent === 'browse_nearby' ||
          rawIntent === 'search_category'
            ? rawIntent
            : 'search_item';

        const kFr = Array.isArray(p.keywordsFr)
          ? p.keywordsFr.map((w: any) => String(w || '').trim().toLowerCase()).filter((w: string) => w.length >= 2).slice(0, 5)
          : [];
        const kAr = Array.isArray(p.keywordsAr)
          ? p.keywordsAr.map((w: any) => String(w || '').trim()).filter((w: string) => w.length >= 2).slice(0, 5)
          : [];
        const expanded = this.expandStrictSynonyms(kFr, kAr);

        const rawGender = String(p.gender || '').trim().toLowerCase();
        const gender: ExtractedBarterIntent['gender'] =
          rawGender === 'femme' || rawGender === 'homme' || rawGender === 'enfant' || rawGender === 'unisexe'
            ? rawGender
            : '';

        return {
          transcript: String(p.transcript || dto.message || '').trim(),
          language: lang,
          intent,
          keywordsFr: expanded.fr,
          keywordsAr: expanded.ar,
          offeredItem: String(p.offeredItem || '').trim(),
          category: String(p.category || '').trim(),
          gender,
          size: String(p.size || '').trim().toUpperCase(),
          campus: String(p.campus || '').trim().toUpperCase(),
          requestedCity: this.resolveCanonicalCity(String(p.requestedCity || '')),
          nearMe: Boolean(p.nearMe),
          conversationalReply: String(p.conversationalReply || '').trim(),
          provider: `gemini:${model}`,
        };
      } catch (err: any) {
        this.logger.warn(`Gemini AI Assistant (${model}) error: ${err?.message || err}`);
      }
    }

    return null;
  }

  async chat(dto: AiChatRequestDto) {
    const hasText = Boolean(dto?.message && dto.message.trim().length > 0);
    const hasAudio = Boolean(dto?.audioBase64 && dto.audioBase64.trim().length > 0);
    const hasImage = Boolean(dto?.imageBase64 && dto.imageBase64.trim().length > 0);

    if (!hasText && !hasAudio && !hasImage) {
      throw new BadRequestException(
        'Veuillez envoyer un message texte, une photo ou un enregistrement vocal.',
      );
    }

    let extracted = await this.extractIntentWithGemini(dto);
    if (!extracted) {
      if ((hasAudio || hasImage) && !hasText) {
        throw new BadRequestException(
          'L’analyse multimodale IA est temporairement indisponible. Réessayez ou écrivez votre message.',
        );
      }
      extracted = this.extractIntentFallback(dto.message || '');
    } else if (
      extracted.intent === 'search_item' &&
      extracted.keywordsFr.length === 0 &&
      extracted.keywordsAr.length === 0 &&
      extracted.transcript
    ) {
      // Only fall back to deterministic keyword extraction if Gemini returned search_item with empty keywords
      const fb = this.extractIntentFallback(extracted.transcript);
      extracted.keywordsFr = fb.keywordsFr;
      extracted.keywordsAr = fb.keywordsAr;
      if (!extracted.requestedCity && fb.requestedCity) {
        extracted.requestedCity = fb.requestedCity;
      }
    }

    const effectiveCity = this.resolveCanonicalCity(
      extracted.requestedCity || dto.userCity || '',
    );
    const lang = extracted.language;

    if (
      extracted.intent === 'general_help' &&
      extracted.keywordsFr.length === 0 &&
      extracted.keywordsAr.length === 0 &&
      !extracted.category
    ) {
      const defaultHelp =
        lang === 'darija'
          ? 'مرحبا بيك فتروكلي! قول ليا شنو بغيتي تبدل (بالكتابة ولا بالصوت، بحال: "بغيت نبدل مع شي كاسكيطة قريبة ليا") وغادي نجبد ليك غير الإعلانات الحقيقية لي مطابقة فالتطبيق.'
          : lang === 'ar'
            ? 'مرحباً بك في تروكلي! أخبرني كتابةً أو صوتياً بما تود مقايضته وسأعرض لك الإعلانات المطابقة بدقة بالقرب منك.'
            : 'Bienvenue sur l’assistant Trocly ! Dites-moi à l’écrit ou par message vocal ce que vous cherchez à troquer et je chercherai les annonces exactes disponibles près de vous.';

      return {
        reply: extracted.conversationalReply || defaultHelp,
        transcript: extracted.transcript,
        language: lang,
        detectedQuery: '',
        effectiveCity: effectiveCity || null,
        provider: extracted.provider,
        suggestions: this.buildSuggestions(lang, effectiveCity),
        listings: [],
      };
    }

    const allActive = await this.listingRepo.find({
      where: { status: ListingStatus.ACTIVE },
      relations: { user: true, city: true },
      order: { createdAt: 'DESC' },
      take: 250,
    });

    const frTerms = extracted.keywordsFr.filter((w) => w.length >= 2);
    const arTerms = extracted.keywordsAr.filter((w) => w.length >= 2);
    const isSpecificItemSearch =
      extracted.intent === 'search_item' || frTerms.length > 0 || arTerms.length > 0;
    const isCategoryOnlySearch =
      !isSpecificItemSearch &&
      (extracted.intent === 'search_category' ||
        Boolean(extracted.category || extracted.gender || extracted.campus));

    const scored: Array<{
      listing: Listing;
      keywordScore: number;
      sameCity: boolean;
      distanceKm: number | null;
      matchType: 'offers_item' | 'seeks_item' | 'nearby';
    }> = [];

    for (const item of allActive) {
      const titleNorm = this.stripAccents((item.title || '').toLowerCase());
      const descNorm = this.stripAccents((item.description || '').toLowerCase());
      const catNorm = this.stripAccents((item.category || '').toLowerCase());
      const titleAr = item.titleAr || '';
      const descAr = item.descriptionAr || '';

      let score = 0;

      if (isSpecificItemSearch) {
        // Match ONLY what the listing actually IS (title / description whole-word match).
        // Never match by broad category or by what the seller wishes to receive!
        for (const frTerm of frTerms) {
          if (this.matchesWholeWordFr(titleNorm, frTerm)) score += 15;
          else if (this.matchesWholeWordFr(descNorm, frTerm)) score += 6;
        }
        for (const arTerm of arTerms) {
          if (
            this.matchesWholeWordAr(titleAr, arTerm) ||
            this.matchesWholeWordAr(item.title || '', arTerm)
          ) {
            score += 15;
          } else if (
            this.matchesWholeWordAr(descAr, arTerm) ||
            this.matchesWholeWordAr(item.description || '', arTerm)
          ) {
            score += 6;
          }
        }
        if (score === 0) continue;
      } else if (isCategoryOnlySearch) {
        const targetCat = this.stripAccents((extracted.category || '').toLowerCase());
        if (targetCat && !catNorm.includes(targetCat)) continue;
        score = 10;
      } else {
        // browse_nearby ("qu'est-ce qu'il y a près de moi ?")
        score = 1;
      }

      // Apply strict gender / size / campus facet filtering & boosting
      const itemGender = String(item.attributes?.gender || '').trim().toLowerCase();
      if (extracted.gender) {
        if (itemGender && itemGender !== 'unisexe' && itemGender !== extracted.gender) {
          continue;
        }
        const genderMatchesAttr = itemGender === extracted.gender || itemGender === 'unisexe';
        const genderMatchesText = this.matchesWholeWordFr(
          `${titleNorm} ${descNorm}`,
          extracted.gender,
        );
        if (genderMatchesAttr) score += 8;
        else if (genderMatchesText) score += 5;
        else if (!isSpecificItemSearch) continue;
      }

      const itemSize = String(item.attributes?.size || '').trim().toUpperCase();
      if (extracted.size) {
        if (itemSize && itemSize !== extracted.size) {
          continue;
        }
        if (
          itemSize === extracted.size ||
          this.matchesWholeWordFr(`${titleNorm} ${descNorm}`, extracted.size.toLowerCase())
        ) {
          score += 6;
        }
      }

      const itemCampus = this.stripAccents(
        `${item.attributes?.campus || ''} ${item.attributes?.neighborhood || ''}`.toLowerCase(),
      );
      if (extracted.campus) {
        const cNeedle = this.stripAccents(extracted.campus.toLowerCase());
        if (itemCampus.includes(cNeedle) || `${titleNorm} ${descNorm}`.includes(cNeedle)) {
          score += 8;
        } else if (!isSpecificItemSearch) {
          continue;
        }
      }

      const itemCity = this.resolveCanonicalCity(item.city?.name || '');
      const sameCity =
        Boolean(effectiveCity) &&
        this.stripAccents(itemCity.toLowerCase()) ===
          this.stripAccents(effectiveCity.toLowerCase());

      // For browse_nearby with a known city, restrict to that city
      if (!isSpecificItemSearch && !isCategoryOnlySearch && effectiveCity && !sameCity) {
        continue;
      }

      let distanceKm: number | null = null;
      const itemLat = Number(item.attributes?.lat);
      const itemLng = Number(item.attributes?.lng);
      if (
        typeof dto.userLat === 'number' &&
        typeof dto.userLng === 'number' &&
        !Number.isNaN(dto.userLat) &&
        !Number.isNaN(dto.userLng)
      ) {
        if (!Number.isNaN(itemLat) && !Number.isNaN(itemLng) && itemLat !== 0) {
          distanceKm = this.haversineKm(dto.userLat, dto.userLng, itemLat, itemLng);
        } else {
          const center = CITY_CENTERS[this.stripAccents(itemCity.toLowerCase())];
          if (center) {
            distanceKm = this.haversineKm(dto.userLat, dto.userLng, center.lat, center.lng);
          }
        }
      }

      scored.push({
        listing: item,
        keywordScore: score,
        sameCity,
        distanceKm,
        matchType: isSpecificItemSearch ? 'offers_item' : 'nearby',
      });
    }

    scored.sort((a, b) => {
      if (a.sameCity !== b.sameCity) return a.sameCity ? -1 : 1;
      if (b.keywordScore !== a.keywordScore) return b.keywordScore - a.keywordScore;
      if (a.distanceKm !== null && b.distanceKm !== null && a.distanceKm !== b.distanceKm) {
        return a.distanceKm - b.distanceKm;
      }
      return 0;
    });

    const top = scored.slice(0, 8);
    const sameCityCount = top.filter((x) => x.sameCity).length;
    const queryLabel =
      (lang === 'fr'
        ? extracted.keywordsFr[0] || extracted.keywordsAr[0]
        : extracted.keywordsAr[0] || extracted.keywordsFr[0]) ||
      extracted.category ||
      '';

    const reply = this.composeGroundedReply({
      lang,
      queryLabel,
      effectiveCity,
      totalFound: top.length,
      sameCityCount,
    });

    return {
      reply,
      transcript: extracted.transcript,
      language: lang,
      detectedQuery: queryLabel,
      effectiveCity: effectiveCity || null,
      provider: extracted.provider,
      suggestions: this.buildSuggestions(lang, effectiveCity),
      listings: top.map((entry) => ({
        ...entry.listing,
        city: entry.listing.city || {
          id: 1,
          name: effectiveCity || 'Meknès',
        },
        cityId: entry.listing.city?.id,
        userId: entry.listing.user?.id || '',
        userName: entry.listing.user?.displayName || 'Membre Trocly',
        sameCity: entry.sameCity,
        distanceKm: entry.distanceKm,
        matchType: entry.matchType,
      })),
    };
  }

  private composeGroundedReply(params: {
    lang: AssistantLanguage;
    queryLabel: string;
    effectiveCity: string;
    totalFound: number;
    sameCityCount: number;
  }): string {
    const { lang, queryLabel, effectiveCity, totalFound, sameCityCount } = params;
    const cityText = this.cityLabel(effectiveCity, lang);

    if (totalFound === 0) {
      if (lang === 'darija') {
        return queryLabel
          ? `ما كاين حتى إعلان ديال « ${queryLabel} » فالتطبيق حالياً${cityText ? ` (لا فـ ${cityText} ولا فمدن أخرى)` : ''}. تقدر تزيد تنبيه فالـ Wishlist بضغطة وحدة باش نعلموك غير يتحط شي عرض!`
          : `ما كاين حتى إعلان مطابق فالتطبيق دابا${cityText ? ` فـ ${cityText}` : ''}. جرّب تكتب اسم غرض آخر ولا زيد تنبيه فالـ Wishlist!`;
      }
      if (lang === 'ar') {
        return queryLabel
          ? `لا يوجد حالياً أي إعلان لـ « ${queryLabel} » في التطبيق${cityText ? ` (سواء في ${cityText} أو المدن الأخرى)` : ''}. يمكنك إنشاء تنبيه في قائمة الرغبات لإشعارك فور توفره!`
          : `لا توجد إعلانات مطابقة حالياً${cityText ? ` في ${cityText}` : ''}. جرّب غرضاً آخر أو أنشئ تنبيهاً في قائمة الرغبات.`;
      }
      return queryLabel
        ? `Il n’y a aucune annonce « ${queryLabel} » disponible dans l’application pour le moment${cityText ? ` (ni à ${cityText} ni dans les autres villes)` : ''}. Créez une alerte Wishlist ci-dessous pour être notifié dès qu’elle est publiée !`
        : `Aucune annonce correspondante trouvée${cityText ? ` à ${cityText}` : ''} pour l’instant.`;
    }

    if (effectiveCity && sameCityCount === 0) {
      if (lang === 'darija') {
        return `ما كاينش « ${queryLabel} » فـ ${cityText} دابا، ولكن لقيت ليك ${totalFound} عرض متوفر فمدن أخرى فالمغرب:`;
      }
      if (lang === 'ar') {
        return `لا يوجد « ${queryLabel} » في ${cityText} حالياً، لكن وجدت ${totalFound} إعلان(ات) في مدن مغربية أخرى:`;
      }
      return `Aucune annonce « ${queryLabel} » à ${cityText} même pour l’instant, mais voici ${totalFound} annonce(s) disponible(s) ailleurs au Maroc :`;
    }

    if (lang === 'darija') {
      return queryLabel
        ? `لقيت ليك ${totalFound} إعلان(ات) ديال « ${queryLabel} »${cityText ? ` قراب ليك فـ ${cityText}` : ''}! ضغط على أي إعلان باش تقترح التبادل بلا فلوس.`
        : `هادو ${totalFound} عروض متوفرة${cityText ? ` قراب ليك فـ ${cityText}` : ''} تقدر تبدل معاهم دابا:`;
    }
    if (lang === 'ar') {
      return queryLabel
        ? `وجدت لك ${totalFound} إعلان(ات) لـ « ${queryLabel} »${cityText ? ` بالقرب منك في ${cityText}` : ''}! اضغط على أي إعلان لاقتراح المقايضة.`
        : `إليك ${totalFound} إعلانات متاحة${cityText ? ` بالقرب منك في ${cityText}` : ''} للمقايضة الآن:`;
    }
    return queryLabel
      ? `Voici ${totalFound} annonce(s) pour « ${queryLabel} »${cityText ? ` près de vous à ${cityText}` : ''} ! Appuyez sur une carte pour proposer votre troc.`
      : `Voici ${totalFound} annonce(s) disponible(s)${cityText ? ` près de vous à ${cityText}` : ''} :`;
  }

  private buildSuggestions(lang: AssistantLanguage, city: string): string[] {
    const c = this.cityLabel(city || 'Meknès', lang);
    if (lang === 'darija') {
      return [
        `بغيت نبدل مع شي بيكالا فـ ${c}`,
        'واش كاين شي كاسك ولا طابليط قريب ليا؟',
        'شنو كاين للإلكترونيات قريب مني؟',
      ];
    }
    if (lang === 'ar') {
      return [
        `أريد مقايضة دراجة في ${c}`,
        'هل توجد سماعات أو لوحة إلكترونية قريبة مني؟',
        'اعرض لي الإلكترونيات القريبة مني',
      ];
    }
    return [
      `Je cherche un vélo à troquer à ${c}`,
      'Montre-moi les casques ou tablettes proches de moi',
      'Quels objets électroniques sont disponibles près de moi ?',
    ];
  }
}
