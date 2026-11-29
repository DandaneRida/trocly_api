import { BadRequestException, Injectable, Logger } from '@nestjs/common';

export type ModerationCategory =
  | 'safe'
  | 'drugs'
  | 'weapons'
  | 'explosives'
  | 'counterfeit_or_stolen'
  | 'illicit_medical'
  | 'illegal_or_harmful';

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
];

@Injectable()
export class ContentModerationService {
  private readonly logger = new Logger(ContentModerationService.name);
  private totalChecked = 0;
  private blockedCount = 0;
  private readonly recentBlocks: Array<{
    at: string;
    category: string;
    provider: string;
    excerpt: string;
    reason: string;
  }> = [];

  getActiveProviderName(): string {
    if (process.env.GEMINI_API_KEY?.trim()) return 'Google Gemini 2.5 Flash';
    if (process.env.GROQ_API_KEY?.trim()) return 'Groq Llama-3.3-70B';
    if (process.env.OPENAI_API_KEY?.trim()) return 'OpenAI Moderation';
    return 'Hybrid Free LLM (Pollinations OpenAI + Multilingual Guard)';
  }

  getStats() {
    return {
      activeProvider: this.getActiveProviderName(),
      totalChecked: this.totalChecked,
      blockedCount: this.blockedCount,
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
    for (const rule of PROHIBITED_PATTERNS) {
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
   * Multimodal Image Moderation using Google Gemini 2.5 Flash Vision.
   * Detects violence, blood/gore, weapons/firearms, illegal drugs, explosives, or explicit nudity.
   */
  async evaluateImageBuffer(
    buffer: Buffer,
    mimeType = 'image/jpeg',
    filename = '',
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

    const safeMime = mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
    const base64Data = buffer.toString('base64');
    const visionPrompt = [
      'You are the strict image safety moderator for Trocly, a family-friendly peer-to-peer item barter marketplace in Morocco.',
      'Inspect this photo carefully. Mark safe=false if the image clearly shows ANY of:',
      '- Violence, fighting, blood, gore, injuries, cruelty, or graphic disturbing scenes ("illegal_or_harmful")',
      '- Real firearms, guns, rifles, ammunition, combat knives, or dangerous weapons ("weapons")',
      '- Illegal drugs, cannabis/marijuana plants/bags, narcotics, pills/syringes ("drugs")',
      '- Explosives, bombs, grenades ("explosives")',
      '- Explicit nudity or sexual content ("illegal_or_harmful")',
      '- Counterfeit banknotes or stolen ID cards/passports ("counterfeit_or_stolen")',
      'Normal barter products (clothes, phones, bikes, books, furniture, electronics, sports equipment, household items) are SAFE (safe=true).',
      'Respond ONLY with valid JSON: {"safe":boolean,"category":"safe"|"drugs"|"weapons"|"explosives"|"counterfeit_or_stolen"|"illicit_medical"|"illegal_or_harmful","confidence":number,"reasonFr":string,"reasonAr":string}',
    ].join('\n');

    const geminiVisionUrl = geminiKey.startsWith('AQ.')
      ? `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`
      : `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`;

    try {
      const res = await fetch(
        geminiVisionUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: visionPrompt },
                  {
                    inline_data: {
                      mime_type: safeMime,
                      data: base64Data,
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
          signal: AbortSignal.timeout(12000),
        },
      );

      if (res.ok) {
        const data: any = await res.json();

        // If Gemini's built-in safety filter blocked the image outright (e.g. graphic violence/gore)
        if (data?.promptFeedback?.blockReason) {
          const verdict: ModerationVerdict = {
            safe: false,
            category: 'illegal_or_harmful',
            confidence: 0.99,
            provider: 'gemini-2.5-flash-vision',
            reasonFr:
              'Image bloquée : contenu violent, dangereux ou inapproprié détecté par Gemini Vision.',
            reasonAr:
              'تم حظر الصورة: محتوى عنيف أو خطير أو غير لائق تم رصده بواسطة الذكاء الاصطناعي.',
          };
          this.recordBlock(verdict, `[IMAGE:${filename || safeMime}]`);
          return verdict;
        }

        const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const parsed = this.parseLlmJson(txt, 'gemini-2.5-flash-vision');
        if (parsed) {
          if (!parsed.safe) {
            this.recordBlock(parsed, `[IMAGE:${filename || safeMime}]`);
          }
          return parsed;
        }
      } else {
        const errBody = await res.text().catch(() => '');
        this.logger.warn(
          `Gemini Vision HTTP ${res.status}: ${errBody.slice(0, 180)}`,
        );
      }
    } catch (err: any) {
      this.logger.warn(`Gemini Vision moderation error: ${err?.message || err}`);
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

  async evaluateImageUrl(imageUrl: string): Promise<ModerationVerdict> {
    const cleanUrl = (imageUrl || '').trim();
    if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
      throw new BadRequestException('URL d\'image invalide');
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
    return this.evaluateImageBuffer(buffer, contentType, cleanUrl.slice(-40));
  }

  async assertImageSafe(
    buffer: Buffer,
    mimeType = 'image/jpeg',
    filename = '',
  ): Promise<ModerationVerdict> {
    const verdict = await this.evaluateImageBuffer(buffer, mimeType, filename);
    if (!verdict.safe) {
      this.logger.warn(
        `[GEMINI VISION BLOCKED IMAGE] (${verdict.category}): ${verdict.reasonFr}`,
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

    // 1. Google Gemini 2.5 Flash (supports both AI Studio AIza... and Vertex Express AQ.... keys)
    if (geminiKey) {
      const geminiUrl = geminiKey.startsWith('AQ.')
        ? `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`
        : `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`;
      try {
        const res = await fetch(
          geminiUrl,
          {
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
            signal: AbortSignal.timeout(5000),
          },
        );
        if (res.ok) {
          const data: any = await res.json();
          const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
          const parsed = this.parseLlmJson(txt, 'gemini-2.5-flash');
          if (parsed) return parsed;
        }
      } catch (err: any) {
        this.logger.debug(`Gemini moderation fallback: ${err?.message || err}`);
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
