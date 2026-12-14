import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Listing, ListingStatus } from './listing.entity';
import { AiChatRequestDto } from './dto/listing.dto';

export type AssistantLanguage = 'darija' | 'ar' | 'fr';

export interface ExtractedBarterIntent {
  transcript: string;
  language: AssistantLanguage;
  intent: 'search_item' | 'browse_nearby' | 'general_help';
  keywordsFr: string[];
  keywordsAr: string[];
  offeredItem: string;
  category: string;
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

const DARIJA_SYNONYMS: Array<{
  match: RegExp;
  fr: string[];
  ar: string[];
}> = [
  { match: /casquette|kaskita|kasketa|كاسكيط|كاسكيطة|قبعة|طاقية|chapeau/i, fr: ['casquette', 'chapeau'], ar: ['قبعة', 'كاسكيطة'] },
  { match: /sberdila|sbardila|سبرديلة|حذاء|chaussure|basket|sneaker|nike|adidas/i, fr: ['chaussures', 'baskets', 'sneakers'], ar: ['حذاء', 'سبرديلة'] },
  { match: /pikala|bikala|بيكالا|بشكليت|دراجة|v[ée]lo|vtt|bicyclette/i, fr: ['vélo', 'vtt'], ar: ['دراجة'] },
  { match: /tilifon|telefon|تلفون|تيليفون|هاتف|t[ée]l[ée]phone|iphone|samsung|smartphone/i, fr: ['téléphone', 'smartphone', 'iphone', 'samsung'], ar: ['هاتف'] },
  { match: /tablette|tablit|طابليط|لوحة|ipad/i, fr: ['tablette', 'ipad'], ar: ['لوحة', 'تابلت'] },
  { match: /pc|laptop|ordinateur|بيسي|حاسوب|macbook/i, fr: ['pc', 'ordinateur', 'laptop', 'macbook'], ar: ['حاسوب'] },
  { match: /casque|kask|كاسك|سماعات|[ée]couteurs|airpods/i, fr: ['casque', 'écouteurs', 'airpods'], ar: ['سماعات'] },
  { match: /ktab|ktouba|كتاب|كتب|رواية|livre|roman|manga/i, fr: ['livre', 'roman', 'manga'], ar: ['كتاب', 'رواية'] },
  { match: /magana|montre|ساعة|مكانة|smartwatch/i, fr: ['montre'], ar: ['ساعة'] },
  { match: /sac|sak|صاك|حقيبة|cartable/i, fr: ['sac'], ar: ['حقيبة'] },
  { match: /veste|manteau|تريكو|جاكيط|سترة|ملابس/i, fr: ['veste', 'manteau'], ar: ['سترة', 'ملابس'] },
  { match: /ps4|ps5|playstation|بلاي|بلايستيشن|console|manette/i, fr: ['ps4', 'ps5', 'playstation', 'console'], ar: ['بلايستيشن'] },
];

const STOP_WORDS = new Set([
  'je', 'veux', ' voudrais', 'voudrais', 'troquer', 'trocker', 'echanger', 'échanger',
  'avec', 'contre', 'une', 'un', 'des', 'les', 'le', 'la', 'mon', 'ma', 'mes',
  'proche', 'pres', 'près', 'moi', 'dans', 'sur', 'cherche', 'recherche', 'trouver',
  'est', 'que', 'qui', 'quoi', 'pour', 'bghit', 'nbadel', 'ntroki', 'ntrocki', 'm3a',
  'chi', 'qrib', 'qriba', 'liya', 'lia', 'wach', 'kayn', 'kayna', 'dyal', 'dial',
  'بغيت', 'نبدل', 'نتروكي', 'مع', 'شي', 'قريب', 'قريبة', 'ليا', 'واش', 'كاين', 'كاينة',
  'أريد', 'اريد', 'مقايضة', 'تبادل', 'ابحث', 'أبحث', 'عن', 'مني', 'في', 'بـ',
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

  private stemWord(raw: string): string {
    const clean = this.stripAccents(raw.toLowerCase().trim());
    if (clean.length > 4 && clean.endsWith('es')) return clean.slice(0, -2);
    if (clean.length > 3 && clean.endsWith('s')) return clean.slice(0, -1);
    return clean;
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
      if (trimmed.includes(key) || noAccent.includes(this.stripAccents(key))) {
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
      /\b(bghit|nbadel|ntroki|ntrocki|m3a|qrib|qriba|liya|wach|kayn|kayna|ch7al|dial|dyal|fin|kifach|salam\s+khoya|kaskita|sberdila|pikala)\b|(بغيت|نبدل|نتروكي|قريب\s*ليا|ديال|واش|كاين|كاينة|فمكناس|فكازا|شنو|عفاك|كاسكيطة|سبرديلة|بيكالا)/i;
    if (darijaMarkers.test(t)) return 'darija';
    if (/[\u0600-\u06FF]/.test(t)) return 'ar';
    return 'fr';
  }

  extractIntentFallback(rawMessage: string): ExtractedBarterIntent {
    const msg = (rawMessage || '').trim();
    const language = this.detectLanguageFromText(msg);

    let requestedCity = '';
    const lower = msg.toLowerCase();
    const noAccent = this.stripAccents(lower);
    for (const [key, info] of Object.entries(CITY_CENTERS)) {
      const kNo = this.stripAccents(key);
      if (
        lower.includes(key) ||
        (kNo.length >= 3 && new RegExp(`(^|\\s|f|ف)${kNo}(\\b|$)`, 'i').test(noAccent))
      ) {
        requestedCity = info.canonical;
        break;
      }
    }

    const keywordsFr = new Set<string>();
    const keywordsAr = new Set<string>();

    for (const syn of DARIJA_SYNONYMS) {
      if (syn.match.test(msg)) {
        syn.fr.forEach((w) => keywordsFr.add(w));
        syn.ar.forEach((w) => keywordsAr.add(w));
      }
    }

    const rawTokens = msg
      .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
      .split(/\s+/)
      .map((w) => w.trim().toLowerCase())
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !STOP_WORDS.has(this.stripAccents(w)));

    for (const tok of rawTokens) {
      if (CITY_CENTERS[tok] || CITY_CENTERS[this.stripAccents(tok)]) continue;
      if (/[\u0600-\u06FF]/.test(tok)) {
        keywordsAr.add(tok);
      } else {
        keywordsFr.add(tok);
      }
    }

    const nearMe =
      /proche|pr[èe]s|autour|qrib|قريب|بالقرب|حدايا/i.test(msg) || Boolean(requestedCity);

    const isGreetingOrHelp =
      keywordsFr.size === 0 &&
      keywordsAr.size === 0 &&
      /^(salam|bonjour|salut|hello|مرحبا|السلام|كفاش|comment|aide|help)\b/i.test(msg);

    const intent: ExtractedBarterIntent['intent'] = isGreetingOrHelp
      ? 'general_help'
      : keywordsFr.size === 0 && keywordsAr.size === 0
        ? 'browse_nearby'
        : 'search_item';

    return {
      transcript: msg,
      language,
      intent,
      keywordsFr: Array.from(keywordsFr).slice(0, 6),
      keywordsAr: Array.from(keywordsAr).slice(0, 6),
      offeredItem: '',
      category: '',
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
      'You are "Trocly AI", the warm, smart barter assistant for Trocly Morocco (100% item-for-item swapping, zero cash prices, QR-verified safe meetings).',
      'Users speak or write in Moroccan Darija (Arabic script OR Latin/Arabizi like "bghit ntroki m3a casquette"), Modern Standard Arabic, or French (or mixed Darija-French).',
      'If an audio clip is provided, listen carefully and transcribe accurately what the user said into "transcript".',
      'Extract search parameters so we can query our PostgreSQL listings database:',
      '- "language": "darija" if Moroccan Darija (Arabic or Latin script), "ar" if Modern Standard Arabic, "fr" if French.',
      '- "intent": "search_item" if looking for a specific item/category to swap, "browse_nearby" if asking what is available nearby without naming an item, or "general_help" if greeting or asking how Trocly/QR/cycles work.',
      '- "keywordsFr": 1 to 5 singular French nouns matching the item the user wants to find/swap (e.g. if user says "كاسكيطة" or "kaskita" or "casquettes", output ["casquette", "chapeau"]). Empty array if general_help/browse_nearby.',
      '- "keywordsAr": 1 to 5 Arabic/Darija nouns for the same item (e.g. ["قبعة", "كاسكيطة"]).',
      '- "offeredItem": item the user says they own/offer in exchange, if any, else "".',
      '- "category": one of "Vêtements"|"Électronique"|"Maison"|"Véhicules"|"Sport"|"Livres"|"Bricolage"|"".',
      '- "requestedCity": canonical Moroccan city name ("Meknès","Fès","Rabat","Casablanca","Marrakech","Tanger","Agadir","Oujda","Kénitra","Tétouan") ONLY if explicitly mentioned by the user, else "".',
      '- "nearMe": true if user asks for items near them ("proche de moi", "قريب ليا", "قريب مني", "حدايا") or names a city.',
      '- "conversationalReply": if intent is "general_help", write a helpful, concise 2-sentence answer in the EXACT language/dialect of the user (use natural Moroccan Darija in Arabic script if they spoke/wrote Darija!). Otherwise write a short 1-sentence friendly intro in their exact language without inventing listing counts.',
      'Reply ONLY with valid JSON matching: {"transcript":string,"language":"darija"|"ar"|"fr","intent":"search_item"|"browse_nearby"|"general_help","keywordsFr":string[],"keywordsAr":string[],"offeredItem":string,"category":string,"requestedCity":string,"nearMe":boolean,"conversationalReply":string}',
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
              temperature: 0.2,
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

        return {
          transcript: String(p.transcript || dto.message || '').trim(),
          language: lang,
          intent:
            p.intent === 'general_help' || p.intent === 'browse_nearby'
              ? p.intent
              : 'search_item',
          keywordsFr: Array.isArray(p.keywordsFr)
            ? p.keywordsFr.map((w: any) => String(w || '').trim().toLowerCase()).filter(Boolean).slice(0, 6)
            : [],
          keywordsAr: Array.isArray(p.keywordsAr)
            ? p.keywordsAr.map((w: any) => String(w || '').trim()).filter(Boolean).slice(0, 6)
            : [],
          offeredItem: String(p.offeredItem || '').trim(),
          category: String(p.category || '').trim(),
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

    if (!hasText && !hasAudio) {
      throw new BadRequestException(
        'Veuillez envoyer un message texte ou un enregistrement vocal.',
      );
    }

    let extracted = await this.extractIntentWithGemini(dto);
    if (!extracted) {
      if (hasAudio && !hasText) {
        throw new BadRequestException(
          "La reconnaissance vocale IA est temporairement indisponible. Réessayez ou écrivez votre message.",
        );
      }
      extracted = this.extractIntentFallback(dto.message || '');
    }

    // Merge fallback synonyms so Darija terms always match French/Arabic DB listings
    if (extracted.transcript) {
      const fb = this.extractIntentFallback(extracted.transcript);
      const mergedFr = new Set([...extracted.keywordsFr, ...fb.keywordsFr]);
      const mergedAr = new Set([...extracted.keywordsAr, ...fb.keywordsAr]);
      extracted.keywordsFr = Array.from(mergedFr).slice(0, 8);
      extracted.keywordsAr = Array.from(mergedAr).slice(0, 8);
      if (!extracted.requestedCity && fb.requestedCity) {
        extracted.requestedCity = fb.requestedCity;
      }
    }

    const effectiveCity = this.resolveCanonicalCity(
      extracted.requestedCity || dto.userCity || '',
    );
    const lang = extracted.language;

    if (extracted.intent === 'general_help' && extracted.keywordsFr.length === 0 && extracted.keywordsAr.length === 0) {
      const defaultHelp =
        lang === 'darija'
          ? 'مرحبا بيك فتروكلي! قول ليا شنو بغيتي تبدل (بالكتابة ولا بالصوت، بحال: "بغيت نبدل مع شي كاسكيطة قريبة ليا") وغادي نجبد ليك كاع العروض القراب ليك بلا فلوس.'
          : lang === 'ar'
            ? 'مرحباً بك في تروكلي! أخبرني كتابةً أو صوتياً بما تود مقايضته (مثلاً: "أريد مقايضة قبعة قريبة مني") وسأعرض لك الإعلانات القريبة منك.'
            : 'Bienvenue sur l’assistant Trocly ! Dites-moi à l’écrit ou par message vocal ce que vous cherchez à troquer (ex. « Je veux troquer avec une casquette proche de moi ») et je vous liste les annonces près de vous.';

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

    // Query active listings and rank by keyword match + proximity
    const allActive = await this.listingRepo.find({
      where: { status: ListingStatus.ACTIVE },
      relations: { user: true, city: true },
      order: { createdAt: 'DESC' },
      take: 250,
    });

    const frStems = extracted.keywordsFr
      .map((w) => this.stemWord(w))
      .filter((w) => w.length >= 2);
    const arTerms = extracted.keywordsAr
      .map((w) => w.trim())
      .filter((w) => w.length >= 2);
    const hasSearchTerms = frStems.length > 0 || arTerms.length > 0;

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
      const wishesFr = Array.isArray(item.attributes?.wishes)
        ? this.stripAccents(item.attributes.wishes.join(' ').toLowerCase())
        : '';
      const wishesAr = Array.isArray(item.wishesAr) ? item.wishesAr.join(' ') : '';

      let offerScore = 0;
      let seekScore = 0;

      for (const stem of frStems) {
        if (titleNorm.includes(stem)) offerScore += 12;
        else if (descNorm.includes(stem)) offerScore += 5;
        if (wishesFr.includes(stem)) seekScore += 7;
      }
      for (const arTerm of arTerms) {
        if (titleAr.includes(arTerm) || (item.title || '').includes(arTerm)) offerScore += 12;
        else if (descAr.includes(arTerm) || (item.description || '').includes(arTerm)) offerScore += 5;
        if (wishesAr.includes(arTerm)) seekScore += 7;
      }

      if (
        extracted.category &&
        catNorm.includes(this.stripAccents(extracted.category.toLowerCase()))
      ) {
        offerScore += hasSearchTerms ? 3 : 8;
      }

      const keywordScore = Math.max(offerScore, seekScore);
      if (hasSearchTerms && keywordScore === 0) continue;

      const itemCity = this.resolveCanonicalCity(item.city?.name || '');
      const sameCity =
        Boolean(effectiveCity) &&
        this.stripAccents(itemCity.toLowerCase()) ===
          this.stripAccents(effectiveCity.toLowerCase());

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
        keywordScore,
        sameCity,
        distanceKm,
        matchType: !hasSearchTerms
          ? 'nearby'
          : offerScore >= seekScore
            ? 'offers_item'
            : 'seeks_item',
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
          ? `ما لقيت حتى إعلان ديال « ${queryLabel} » دابا${cityText ? ` فـ ${cityText}` : ''}. تقدر تزيد تنبيه فالـ Wishlist باش نعلموك غير يتحط شي عرض قريب ليك!`
          : `ما كاين حتى إعلان مطابق دابا${cityText ? ` فـ ${cityText}` : ''}. جرّب كلمة أخرى ولا زيد تنبيه فالـ Wishlist!`;
      }
      if (lang === 'ar') {
        return queryLabel
          ? `لم أجد حالياً أي إعلان لـ « ${queryLabel} »${cityText ? ` في ${cityText}` : ''}. يمكنك إضافة تنبيه في قائمة الرغبات لإشعارك فور توفره بالقرب منك!`
          : `لا توجد إعلانات مطابقة حالياً${cityText ? ` في ${cityText}` : ''}. جرّب بحثاً آخر أو أنشئ تنبيهاً في قائمة الرغبات.`;
      }
      return queryLabel
        ? `Je n’ai trouvé aucune annonce pour « ${queryLabel} » disponible${cityText ? ` à ${cityText}` : ''} pour le moment. Vous pouvez créer une alerte Wishlist en 1 clic pour être prévenu dès qu’elle est publiée près de vous !`
        : `Aucune annonce correspondante trouvée${cityText ? ` à ${cityText}` : ''} pour l’instant. Essayez un autre objet ou créez une alerte Wishlist !`;
    }

    if (effectiveCity && sameCityCount === 0) {
      if (lang === 'darija') {
        return `ما لقيتش « ${queryLabel} » فـ ${cityText} بالضبط، ولكن هادو ${totalFound} عروض متوفرة فمدن قريبة فالمغرب تقدر تشوفهم:`;
      }
      if (lang === 'ar') {
        return `لم أجد « ${queryLabel} » في ${cityText} حالياً، لكن إليك ${totalFound} إعلانات متاحة في مدن مغربية أخرى:`;
      }
      return `Aucune annonce « ${queryLabel} » à ${cityText} même pour l’instant, mais voici ${totalFound} annonce(s) disponible(s) dans d’autres villes au Maroc :`;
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
        `بغيت نبدل مع شي كاسكيطة فـ ${c}`,
        'واش كاين شي بيكالا ولا سبرديلة قريبة ليا؟',
        'شنو كاين للإلكترونيات قريب مني؟',
      ];
    }
    if (lang === 'ar') {
      return [
        `أريد مقايضة قبعة في ${c}`,
        'هل توجد دراجة أو حذاء رياضي قريب مني؟',
        'اعرض لي الإلكترونيات القريبة مني',
      ];
    }
    return [
      `Je veux troquer avec une casquette à ${c}`,
      'Montre-moi les vélos ou baskets proches de moi',
      'Quels objets électroniques sont disponibles près de moi ?',
    ];
  }
}
