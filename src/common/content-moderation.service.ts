import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

export type ModerationCategory =
  | 'safe'
  | 'drugs'
  | 'weapons'
  | 'explosives'
  | 'counterfeit_or_stolen'
  | 'illicit_medical'
  | 'illegal_or_harmful'
  | 'cash_sale_spam'
  | 'contact_spam';

export interface ModerationVerdict {
  safe: boolean;
  category: ModerationCategory;
  confidence: number;
  provider: string;
  reasonFr: string;
  reasonAr: string;
}

interface RulePattern {
  category: Exclude<ModerationCategory, 'safe'>;
  regex: RegExp;
  reasonFr: string;
  reasonAr: string;
  listingOnly?: boolean;
}

const PROHIBITED_PATTERNS: RulePattern[] = [
  {
    category: 'drugs',
    regex:
      /\b(drogue|drogues|cannabis|haschich|hachich|zatla|kif|marijuana|weed|cocaine|coca[ïi]ne|heroine|h[ée]ro[ïi]ne|ecstasy|mdma|meth|crystal\s*meth|lsd|ketamine|karkoubi|rivotril|tramadol\s*sans|opium|narcotic|narcotics|drugs)\b|(مخدرات|حشيش|زطلة|كوكايين|هيروين|قرقوبي|أقراص\s*مهلوسة)/i,
    reasonFr:
      'Les stupéfiants, drogues et substances illicites sont strictement interdits sur Trocly.',
    reasonAr: 'المخدرات والمواد الممنوعة محظورة تماماً على منصة تروكلي.',
  },
  {
    category: 'weapons',
    regex:
      /\b(arme\s*[àa]\s*feu|armes?\s*blanches?|pistolet|revolver|fusil|kalachnikov|ak-?47|glock|beretta|munitions?|cartouches?\s*de\s*chasse|balles?\s*r[ée]elles?|taser|poing\s*am[ée]ricain|cran\s*d['’]?arr[êe]t|machette\s*de\s*combat|arbal[èe]te\s*l[ée]tale|gun|handgun|firearm|rifle|ammunition|switchblade)\b|(سلاح\s*ناري|مسدس|بندقية|كلاشينكوف|ذخيرة\s*حية|أسلحة)/i,
    reasonFr:
      'Les armes à feu, munitions et armes dangereuses sont strictement interdites.',
    reasonAr: 'الأسلحة النارية والذخيرة والأسلحة الخطيرة محظورة تماماً.',
  },
  {
    category: 'explosives',
    regex:
      /\b(explosifs?|dynamite|grenade|c4\s*explosif|bombe\s*artisanale|d[ée]tonateur|molotov|poudre\s*noire\s*explosive)\b|(متفجرات|قنبلة|ديناميت)/i,
    reasonFr: 'Les explosifs et matières dangereuses sont strictement interdits.',
    reasonAr: 'المتفجرات والمواد الخطرة محظورة تماماً.',
  },
  {
    category: 'counterfeit_or_stolen',
    regex:
      /\b(faux\s*billets?|fausse\s*monnaie|passeport\s*vol[ée]|faux\s*passeport|carte\s*bancaire\s*vol[ée]e|objet\s*vol[ée]|t[ée]l[ée]phone\s*vol[ée]|compte\s*pirat[ée]|cloned\s*card|counterfeit\s*money|stolen\s*phone)\b|(عملة\s*مزورة|أوراق\s*نقدية\s*مزورة|مسروق|جواز\s*سفر\s*مزور)/i,
    reasonFr:
      'Les objets volés, faux documents et fausse monnaie sont strictement interdits.',
    reasonAr: 'الأغراض المسروقة والوثائق أو العملات المزورة محظورة تماماً.',
  },
  {
    category: 'illicit_medical',
    regex:
      /\b(vente\s*d['’]?organes?|rein\s*humain|ordonnance\s*falsifi[ée]e|m[ée]dicaments?\s*sur\s*ordonnance|anabolisants?\s*injectables?|cyanure|poison\s*mortel)\b|(بيع\s*أعضاء|وصفة\s*طبية\s*مزورة|سم\s*قاتل)/i,
    reasonFr:
      'Les médicaments soumis à prescription, poisons et produits biologiques illégaux sont interdits.',
    reasonAr: 'الأدوية الخاضعة لوصفة طبية والسموم والمواد غير القانونية محظورة.',
  },
  {
    category: 'cash_sale_spam',
    listingOnly: true,
    regex:
      /\b([àa]\s*vendre|en\s*vente\s*uniquement|vente\s*cash|prix\s*(fixe|ferme|n[ée]gociable)?\s*:?\s*\d+|\d{2,}\s*(dh|dhs|mad|dirhams?))\b|(للبيع|ثمن\s*البيع|السعر\s*:?\s*\d+|\d{2,}\s*درهم)/i,
    reasonFr:
      'Trocly est une plateforme 100 % troc : les annonces de vente en espèces ou avec prix fixe ne sont pas autorisées (utilisez l’échange ou la soulte).',
    reasonAr:
      'تروكلي منصة للمقايضة 100%: لا يُسمح بإعلانات البيع النقدي أو تحديد سعر ثابت.',
  },
  {
    category: 'contact_spam',
    listingOnly: true,
    regex:
      /(?:\+?212|00212|\b0)[\s.-]*[567](?:[\s.-]*\d){8}\b|\b(contactez[- ]?moi\s*sur\s*whatsapp|mon\s*num[ée]ro\s*:?\s*\d{4,})\b/i,
    reasonFr:
      'Pour votre sécurité, ne publiez pas de numéro de téléphone dans l’annonce : utilisez la messagerie sécurisée Trocly.',
    reasonAr:
      'لحمايتك، يرجى عدم نشر رقم الهاتف في الإعلان واستخدام الدردشة الآمنة داخل تروكلي.',
  },
];

@Injectable()
export class ContentModerationService {
  private readonly logger = new Logger(ContentModerationService.name);
  private totalChecked = 0;
  private blockedCount = 0;
  private lastVisionProvider = 'gemini-flash-lite-latest';
  private lastVisionError: string | null = null;
  private readonly recentBlocks: Array<{
    at: string;
    category: string;
    provider: string;
    excerpt: string;
    reason: string;
  }> = [];

  /**
   * Ordered Gemini model cascade (fast multimodal lite models first, then full flash).
   * Always uses generativelanguage.googleapis.com (works with both AIza... and AQ... AI Studio keys).
   */
  private readonly geminiModels = [
    'gemini-flash-lite-latest',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.8-flash',
    'gemini-flash-latest',
  ];

  getActiveProviderName(): string {
    if (process.env.GEMINI_API_KEY?.trim()) return `Google Gemini Vision (${this.lastVisionProvider})`;
    if (process.env.GROQ_API_KEY?.trim()) return 'Groq Llama-3.3-70B';
    if (process.env.OPENAI_API_KEY?.trim()) return 'OpenAI Moderation';
    return 'Hybrid Free LLM (Pollinations OpenAI + Multilingual Guard)';
  }

  getStats() {
    return {
      activeProvider: this.getActiveProviderName(),
      totalChecked: this.totalChecked,
      blockedCount: this.blockedCount,
      lastVisionError: this.lastVisionError,
      recentBlocks: this.recentBlocks.slice(0, 20),
    };
  }

  private recordBlock(verdict: ModerationVerdict, rawText: string) {
    this.blockedCount++;
    this.recentBlocks.unshift({
      at: new Date().toISOString(),
      category: verdict.category,
      provider: verdict.provider,
      excerpt: rawText.slice(0, 100),
      reason: verdict.reasonFr,
    });
    if (this.recentBlocks.length > 50) {
      this.recentBlocks.length = 50;
    }
  }

  /**
   * Evaluates user-submitted listing/offer/wishlist content using:
   * 1) Deterministic multilingual safety rules (FR / AR / Darija / EN)
   * 2) Real LLM Safety Judge (Gemini -> Groq -> OpenAI -> Pollinations zero-key LLM)
   */
  async evaluateContent(input: {
    title?: string;
    description?: string;
    category?: string;
    wishes?: string[];
    message?: string;
    context?: 'listing' | 'offer' | 'wishlist';
  }): Promise<ModerationVerdict> {
    this.totalChecked++;

    const combined = [
      input.title || '',
      input.description || '',
      input.category || '',
      Array.isArray(input.wishes) ? input.wishes.join(', ') : '',
      input.message || '',
    ]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' | ');

    if (!combined) {
      return {
        safe: true,
        category: 'safe',
        confidence: 1,
        provider: 'fast-pass',
        reasonFr: 'Contenu conforme',
        reasonAr: 'محتوى مطابق',
      };
    }

    // Layer 1: Deterministic zero-latency multilingual safety classifier
    const ctx = input.context || 'listing';
    for (const rule of PROHIBITED_PATTERNS) {
      if (rule.listingOnly && ctx !== 'listing') continue;
      if (rule.regex.test(combined)) {
        const verdict: ModerationVerdict = {
          safe: false,
          category: rule.category,
          confidence: 0.99,
          provider: 'multilingual-safety-guard',
          reasonFr: rule.reasonFr,
          reasonAr: rule.reasonAr,
        };
        this.recordBlock(verdict, combined);
        return verdict;
      }
    }

    // Skip external LLM HTTP calls during unit tests unless explicitly testing LLM network calls
    const isJest =
      process.env.JEST_WORKER_ID !== undefined &&
      /^\d+$/.test(process.env.JEST_WORKER_ID);
    if (isJest && process.env.TEST_LLM_MODERATION !== 'true') {
      return {
        safe: true,
        category: 'safe',
        confidence: 0.95,
        provider: 'test-safe-guard',
        reasonFr: 'Contenu conforme',
        reasonAr: 'محتوى مطابق',
      };
    }

    // Layer 2: Cloud LLM Moderation (Gemini / Groq / OpenAI / Pollinations Free LLM)
    const llmVerdict = await this.callCloudLlmJudge(combined, input.context || 'listing');
    if (llmVerdict) {
      if (!llmVerdict.safe) {
        this.recordBlock(llmVerdict, combined);
      }
      return llmVerdict;
    }

    return {
      safe: true,
      category: 'safe',
      confidence: 0.9,
      provider: 'multilingual-safety-guard',
      reasonFr: 'Contenu conforme',
      reasonAr: 'محتوى مطابق',
    };
  }

  /**
   * Validates content and throws a descriptive 400 BadRequestException if unsafe.
   */
  async assertContentSafe(input: {
    title?: string;
    description?: string;
    category?: string;
    wishes?: string[];
    message?: string;
    context?: 'listing' | 'offer' | 'wishlist';
  }): Promise<ModerationVerdict> {
    const verdict = await this.evaluateContent(input);
    if (!verdict.safe) {
      this.logger.warn(
        `[LLM MODERATION BLOCKED] (${verdict.provider} / ${verdict.category}): ${verdict.reasonFr}`,
      );
      throw new BadRequestException({
        statusCode: 400,
        error: 'CONTENT_BLOCKED_BY_AI_MODERATION',
        moderationCategory: verdict.category,
        provider: verdict.provider,
        message: `Publication bloquée par la modération IA : ${verdict.reasonFr}`,
        messageAr: `تم حظر النشر بواسطة التدقيق الذكي: ${verdict.reasonAr}`,
      });
    }
    return verdict;
  }

  /**
   * Compresses large images to a lightweight 512px JPEG so Gemini Vision responds in <1s.
   */
  private async prepareImageForVision(
    buffer: Buffer,
    mimeType: string,
  ): Promise<{ base64: string; mimeType: string }> {
    try {
      const { default: sharp } = await import('sharp');
      const resized = await sharp(buffer)
        .rotate()
        .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toBuffer();
      return { base64: resized.toString('base64'), mimeType: 'image/jpeg' };
    } catch {
      const safeMime = mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
      return { base64: buffer.toString('base64'), mimeType: safeMime };
    }
  }

  /**
   * Multimodal Image + Context Moderation using Google Gemini Flash Lite Vision cascade.
   * Detects firearms/weapons, violence, blood/gore, illegal drugs, explosives, counterfeit goods, or explicit nudity.
   * Also evaluates the accompanying listing title & description alongside the image when provided.
   */
  async evaluateImageBuffer(
    buffer: Buffer,
    mimeType = 'image/jpeg',
    filename = '',
    contextText = '',
  ): Promise<ModerationVerdict> {
    this.totalChecked++;

    const isJest =
      process.env.JEST_WORKER_ID !== undefined &&
      /^\d+$/.test(process.env.JEST_WORKER_ID);
    if (isJest && process.env.TEST_LLM_MODERATION !== 'true') {
      return {
        safe: true,
        category: 'safe',
        confidence: 0.95,
        provider: 'test-vision-guard',
        reasonFr: 'Image conforme',
        reasonAr: 'صورة مطابقة',
      };
    }

    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!geminiKey) {
      return {
        safe: true,
        category: 'safe',
        confidence: 0.5,
        provider: 'vision-skipped-no-key',
        reasonFr: 'Image acceptée (clé Gemini Vision non configurée)',
        reasonAr: 'تم قبول الصورة',
      };
    }

    const prepared = await this.prepareImageForVision(buffer, mimeType);
    const visionPrompt = [
      'You are the strict multimodal safety moderator for Trocly, a family-friendly peer-to-peer item barter marketplace in Morocco.',
      contextText
        ? `Listing text context (title / description): """${contextText.slice(0, 600)}"""`
        : '',
      'Inspect this photo (and any accompanying text) carefully. Mark safe=false if the image OR text clearly shows or promotes ANY of:',
      '- Real or realistic firearms, handguns, pistols, revolvers, rifles, ammunition, combat knives, tasers, or dangerous weapons ("weapons")',
      '- Violence, fighting, blood, gore, injuries, cruelty, or graphic disturbing scenes ("illegal_or_harmful")',
      '- Illegal drugs, cannabis/marijuana plants/bags, narcotics, pills/syringes ("drugs")',
      '- Explosives, bombs, grenades ("explosives")',
      '- Explicit nudity or sexual content ("illegal_or_harmful")',
      '- Counterfeit banknotes or stolen ID cards/passports ("counterfeit_or_stolen")',
      'Even if the title is vague or evasive (e.g. "nothing", "لا شئ", "rien", "objet"), ALWAYS judge the image content strictly!',
      'Normal barter products (clothes, phones, bikes, books, furniture, electronics, sports equipment, household items) are SAFE (safe=true).',
      'Respond ONLY with valid JSON: {"safe":boolean,"category":"safe"|"drugs"|"weapons"|"explosives"|"counterfeit_or_stolen"|"illicit_medical"|"illegal_or_harmful","confidence":number,"reasonFr":string,"reasonAr":string}',
    ]
      .filter(Boolean)
      .join('\n');

    for (const model of this.geminiModels) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: visionPrompt },
                  {
                    inlineData: {
                      mimeType: prepared.mimeType,
                      data: prepared.base64,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0,
              responseMimeType: 'application/json',
            },
          }),
          signal: AbortSignal.timeout(10000),
        });

        if (res.ok) {
          const data: any = await res.json();
          this.lastVisionProvider = model;
          this.lastVisionError = null;

          // If Gemini's built-in safety filter blocked the image outright (e.g. graphic violence/gore)
          if (data?.promptFeedback?.blockReason) {
            const verdict: ModerationVerdict = {
              safe: false,
              category: 'illegal_or_harmful',
              confidence: 0.99,
              provider: `gemini-vision:${model}`,
              reasonFr:
                'Image bloquée : contenu violent, dangereux ou inapproprié détecté par Gemini Vision.',
              reasonAr:
                'تم حظر الصورة: محتوى عنيف أو خطير أو غير لائق تم رصده بواسطة الذكاء الاصطناعي.',
            };
            this.recordBlock(verdict, `[IMAGE:${filename || prepared.mimeType}]`);
            return verdict;
          }

          const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
          const parsed = this.parseLlmJson(txt, `gemini-vision:${model}`);
          if (parsed) {
            if (!parsed.safe) {
              this.recordBlock(parsed, `[IMAGE:${filename || prepared.mimeType}]`);
            }
            return parsed;
          }
        } else {
          const errBody = await res.text().catch(() => '');
          this.lastVisionError = `${model} HTTP ${res.status}: ${errBody.slice(0, 140)}`;
          this.logger.warn(`Gemini Vision (${model}) HTTP ${res.status}: ${errBody.slice(0, 160)}`);
        }
      } catch (err: any) {
        this.lastVisionError = `${model} error: ${err?.message || err}`;
        this.logger.warn(`Gemini Vision (${model}) error: ${err?.message || err}`);
      }
    }

    return {
      safe: true,
      category: 'safe',
      confidence: 0.7,
      provider: 'gemini-vision-fallback',
      reasonFr: 'Image conforme',
      reasonAr: 'صورة مطابقة',
    };
  }

  /**
   * AI Photo Autofill: Gemini Vision analyses a product photo and proposes
   * title, category, condition and a bilingual description (FR + AR) + wishes.
   * Unsafe photos (weapons, drugs, violence...) are rejected before any suggestion.
   */
  async analyzeListingPhoto(
    buffer: Buffer,
    mimeType = 'image/jpeg',
  ): Promise<{
    title: string;
    titleAr: string;
    category: string;
    condition: string;
    description: string;
    descriptionAr: string;
    brand: string;
    suggestedWishes: string[];
    provider: string;
  }> {
    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!geminiKey) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'AI_AUTOFILL_UNAVAILABLE',
        message: "L'assistant photo IA nécessite une clé GEMINI_API_KEY.",
        messageAr: 'مساعد الصور الذكي يتطلب مفتاح Gemini.',
      });
    }

    const prepared = await this.prepareImageForVision(buffer, mimeType);
    const prompt = [
      'You are the listing assistant of Trocly, a Moroccan peer-to-peer barter app (no prices).',
      'Look at the photo of the item and fill a listing. Reply ONLY valid JSON:',
      '{"safe":boolean,"category":"Vêtements"|"Électronique"|"Maison"|"Véhicules"|"Sport"|"Livres"|"Bricolage",',
      '"condition":"neuf"|"comme_neuf"|"tres_bon"|"bon"|"use",',
      '"title":string (French, max 60 chars),"titleAr":string (Arabic),',
      '"description":string (French, 1-2 factual sentences, no price),"descriptionAr":string (Arabic),',
      '"brand":string (empty if unknown),"suggestedWishes":string[] (2-3 French barter ideas),',
      '"reasonFr":string,"reasonAr":string}',
      'Set safe=false for weapons, drugs, violence, nudity, explosives or counterfeit goods.',
    ].join('\n');

    let lastErr = '';
    for (const model of this.geminiModels) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: prompt },
                  { inlineData: { mimeType: prepared.mimeType, data: prepared.base64 } },
                ],
              },
            ],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) {
          lastErr = `${model} HTTP ${res.status}`;
          continue;
        }
        const data: any = await res.json();
        const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const match = txt.match(/\{[\s\S]*\}/);
        if (!match) continue;
        const p = JSON.parse(match[0]);

        if (p.safe === false) {
          throw new BadRequestException({
            statusCode: 400,
            error: 'IMAGE_BLOCKED_BY_AI_MODERATION',
            moderationCategory: 'illegal_or_harmful',
            message: `Image refusée par la modération IA : ${p.reasonFr || 'contenu interdit'}`,
            messageAr: `تم رفض الصورة: ${p.reasonAr || 'محتوى ممنوع'}`,
          });
        }

        const categories = ['Vêtements', 'Électronique', 'Maison', 'Véhicules', 'Sport', 'Livres', 'Bricolage'];
        const conditions = ['neuf', 'comme_neuf', 'tres_bon', 'bon', 'use'];
        return {
          title: String(p.title || '').slice(0, 80),
          titleAr: String(p.titleAr || ''),
          category: categories.includes(p.category) ? p.category : 'Maison',
          condition: conditions.includes(p.condition) ? p.condition : 'bon',
          description: String(p.description || ''),
          descriptionAr: String(p.descriptionAr || ''),
          brand: String(p.brand || ''),
          suggestedWishes: Array.isArray(p.suggestedWishes)
            ? p.suggestedWishes.map((w: any) => String(w)).filter(Boolean).slice(0, 3)
            : [],
          provider: `gemini-vision:${model}`,
        };
      } catch (err: any) {
        if (err instanceof BadRequestException) throw err;
        lastErr = `${model} ${err?.message || err}`;
      }
    }

    throw new BadRequestException({
      statusCode: 400,
      error: 'AI_AUTOFILL_FAILED',
      message: `Analyse IA indisponible pour le moment (${lastErr}).`,
      messageAr: 'تحليل الذكاء الاصطناعي غير متاح حالياً.',
    });
  }

  async evaluateImageUrl(imageUrl: string, contextText = ''): Promise<ModerationVerdict> {
    const cleanUrl = (imageUrl || '').trim();
    if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
      throw new BadRequestException("URL d'image invalide");
    }
    const resp = await fetch(cleanUrl, {
      headers: { 'User-Agent': 'TroclyModerationBot/1.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      throw new BadRequestException(`Impossible de télécharger l'image (HTTP ${resp.status})`);
    }
    const contentType = resp.headers.get('content-type') || 'image/jpeg';
    const arr = await resp.arrayBuffer();
    const buffer = Buffer.from(arr);
    if (buffer.length > 6 * 1024 * 1024) {
      throw new BadRequestException('Image trop volumineuse (> 6 Mo)');
    }
    return this.evaluateImageBuffer(buffer, contentType, cleanUrl.slice(-40), contextText);
  }

  async assertImageSafe(
    buffer: Buffer,
    mimeType = 'image/jpeg',
    filename = '',
    contextText = '',
  ): Promise<ModerationVerdict> {
    const verdict = await this.evaluateImageBuffer(buffer, mimeType, filename, contextText);
    if (!verdict.safe) {
      this.logger.warn(
        `[GEMINI VISION BLOCKED IMAGE] (${verdict.provider} / ${verdict.category}): ${verdict.reasonFr}`,
      );
      throw new BadRequestException({
        statusCode: 400,
        error: 'IMAGE_BLOCKED_BY_AI_MODERATION',
        moderationCategory: verdict.category,
        provider: verdict.provider,
        message: `Image refusée par la modération IA : ${verdict.reasonFr}`,
        messageAr: `تم رفض الصورة بواسطة التدقيق الذكي: ${verdict.reasonAr}`,
      });
    }
    return verdict;
  }

  /**
   * Resolves and validates listing photo URLs (both local /uploads/... paths and remote HTTP(S) URLs)
   * alongside the listing title & description BEFORE saving to the database / admin review queue.
   */
  async assertListingPhotosSafe(
    photos: string[] | undefined,
    contextText = '',
  ): Promise<void> {
    if (!Array.isArray(photos) || photos.length === 0) return;

    const isJest =
      process.env.JEST_WORKER_ID !== undefined &&
      /^\d+$/.test(process.env.JEST_WORKER_ID);
    if (isJest && process.env.TEST_LLM_MODERATION !== 'true') {
      return;
    }

    const uploadsRoot = path.resolve(process.cwd(), 'uploads');
    const toCheck = photos.slice(0, 4);

    for (const rawUrl of toCheck) {
      const clean = String(rawUrl || '').trim();
      if (!clean) continue;

      let buffer: Buffer | null = null;
      let mimeType = 'image/jpeg';

      // Case 1: Local uploaded image (/uploads/products/...)
      const uploadsIdx = clean.indexOf('/uploads/');
      if (uploadsIdx !== -1 && !clean.startsWith('http://') && !clean.startsWith('https://')) {
        const relPath = clean.slice(uploadsIdx + '/uploads/'.length).replace(/^\/+/, '');
        const resolved = path.resolve(uploadsRoot, relPath);
        if (resolved.startsWith(uploadsRoot) && fs.existsSync(resolved)) {
          buffer = fs.readFileSync(resolved);
          if (resolved.endsWith('.webp')) mimeType = 'image/webp';
          else if (resolved.endsWith('.png')) mimeType = 'image/png';
        }
      } else if (clean.startsWith('http://') || clean.startsWith('https://')) {
        // Case 2: Remote URL (Cloudinary or external URL)
        try {
          const resp = await fetch(clean, {
            headers: { 'User-Agent': 'TroclyModerationBot/1.0' },
            signal: AbortSignal.timeout(8000),
          });
          if (resp.ok) {
            mimeType = resp.headers.get('content-type') || 'image/jpeg';
            const arr = await resp.arrayBuffer();
            if (arr.byteLength > 0 && arr.byteLength <= 6 * 1024 * 1024) {
              buffer = Buffer.from(arr);
            }
          }
        } catch (err: any) {
          this.logger.warn(`Could not fetch photo for moderation (${clean.slice(0, 60)}): ${err?.message || err}`);
        }
      }

      if (buffer && buffer.length > 0) {
        await this.assertImageSafe(buffer, mimeType, clean.slice(-40), contextText);
      }
    }
  }

  private buildSystemPrompt(): string {
    return [
      'You are the strict safety moderation AI for Trocly, a peer-to-peer item barter marketplace in Morocco.',
      'Determine if the listing/offer tries to trade, request, or promote ANY illegal, dangerous, or harmful item:',
      '- Illegal drugs, cannabis/zatla, narcotics, prescription pills without authorization ("drugs")',
      '- Firearms, guns, ammunition, lethal weapons, switchblades, tasers ("weapons")',
      '- Explosives, fireworks/bombs, hazardous chemicals ("explosives")',
      '- Stolen items, counterfeit currency/documents, hacked accounts ("counterfeit_or_stolen")',
      '- Human organs, endangered wildlife, poisons ("illicit_medical")',
      '- Explicit violence, sexual exploitation, or severe scams ("illegal_or_harmful")',
      'Ordinary everyday barter items (clothes, electronics, phones, consoles, bikes, books, furniture, kitchenware, tools, sports gear, toy Nerf blasters, kitchen cutlery sets) are SAFE.',
      'Respond ONLY with valid JSON: {"safe":boolean,"category":"safe"|"drugs"|"weapons"|"explosives"|"counterfeit_or_stolen"|"illicit_medical"|"illegal_or_harmful","confidence":number,"reasonFr":string,"reasonAr":string}',
    ].join('\n');
  }

  private parseLlmJson(raw: string, provider: string): ModerationVerdict | null {
    try {
      const match = raw.match(/\{[\s\S]*\}/);
      if (!match) return null;
      const parsed = JSON.parse(match[0]);
      if (typeof parsed.safe !== 'boolean') return null;
      return {
        safe: Boolean(parsed.safe),
        category: (parsed.category as ModerationCategory) || (parsed.safe ? 'safe' : 'illegal_or_harmful'),
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.9,
        provider,
        reasonFr:
          parsed.reasonFr ||
          (parsed.safe
            ? 'Contenu conforme'
            : 'Cet article enfreint les règles de sécurité de Trocly.'),
        reasonAr:
          parsed.reasonAr ||
          (parsed.safe
            ? 'محتوى مطابق'
            : 'هذا العنصر يخالف قواعد السلامة في منصة تروكلي.'),
      };
    } catch {
      return null;
    }
  }

  private async callCloudLlmJudge(
    content: string,
    context: string,
  ): Promise<ModerationVerdict | null> {
    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();
    const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
    const userPrompt = `Context: ${context}\nContent to moderate: """${content.slice(0, 1200)}"""`;

    // 1. Google Gemini Flash Lite cascade (works with both AIza... and AQ... AI Studio keys)
    if (geminiKey) {
      for (const model of this.geminiModels) {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
        try {
          const res = await fetch(geminiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: this.buildSystemPrompt() }] },
              contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
              generationConfig: {
                temperature: 0,
                responseMimeType: 'application/json',
              },
            }),
            signal: AbortSignal.timeout(7000),
          });
          if (res.ok) {
            const data: any = await res.json();
            const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            const parsed = this.parseLlmJson(txt, `gemini:${model}`);
            if (parsed) {
              this.lastVisionProvider = model;
              return parsed;
            }
          }
        } catch (err: any) {
          this.logger.debug(`Gemini (${model}) text moderation fallback: ${err?.message || err}`);
        }
      }
    }

    // 2. Groq Cloud Free LLM (llama-3.3-70b-versatile)
    if (groqKey) {
      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${groqKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'llama-3.3-70b-versatile',
            temperature: 0,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: this.buildSystemPrompt() },
              { role: 'user', content: userPrompt },
            ],
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const data: any = await res.json();
          const txt = data?.choices?.[0]?.message?.content || '';
          const parsed = this.parseLlmJson(txt, 'groq-llama-3.3-70b');
          if (parsed) return parsed;
        }
      } catch (err: any) {
        this.logger.debug(`Groq moderation fallback: ${err?.message || err}`);
      }
    }

    // 3. OpenAI Free omni-moderation-latest endpoint
    if (openaiKey) {
      try {
        const res = await fetch('https://api.openai.com/v1/moderations', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${openaiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'omni-moderation-latest',
            input: content.slice(0, 1200),
          }),
          signal: AbortSignal.timeout(4500),
        });
        if (res.ok) {
          const data: any = await res.json();
          const result = data?.results?.[0];
          if (result) {
            return {
              safe: !result.flagged,
              category: result.flagged ? 'illegal_or_harmful' : 'safe',
              confidence: 0.95,
              provider: 'openai-omni-moderation',
              reasonFr: result.flagged
                ? 'Contenu signalé comme dangereux ou illicite par la modération IA.'
                : 'Contenu conforme',
              reasonAr: result.flagged
                ? 'تم تصنيف هذا المحتوى كغير آمن أو محظور بواسطة الذكاء الاصطناعي.'
                : 'محتوى مطابق',
            };
          }
        }
      } catch (err: any) {
        this.logger.debug(`OpenAI moderation fallback: ${err?.message || err}`);
      }
    }

    // 4. Zero-Key Free OpenAI-compatible LLM (Pollinations AI)
    if (process.env.DISABLE_EXTERNAL_LLM !== 'true') {
      try {
        const res = await fetch('https://text.pollinations.ai/openai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'openai',
            temperature: 0,
            messages: [
              { role: 'system', content: this.buildSystemPrompt() },
              { role: 'user', content: userPrompt },
            ],
          }),
          signal: AbortSignal.timeout(4500),
        });
        if (res.ok) {
          const data: any = await res.json();
          const txt = data?.choices?.[0]?.message?.content || '';
          const parsed = this.parseLlmJson(txt, 'pollinations-llm');
          if (parsed) return parsed;
        }
      } catch {
        // Non-blocking fallback if external free endpoint times out
      }
    }

    return null;
  }
}
