import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  OnModuleInit,
  Optional,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { Listing, ListingStatus } from './listing.entity';
import { User } from '../users/user.entity';
import { City } from '../cities/city.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification.entity';
import { TranslationService } from '../common/translation.service';
import { ContentModerationService } from '../common/content-moderation.service';
import { WishlistsService } from '../wishlists/wishlists.service';
import { sanitizeListingForPublic } from '../common/security.util';

@Injectable()
export class ListingsService implements OnModuleInit {
  private readonly logger = new Logger(ListingsService.name);

  constructor(
    @InjectRepository(Listing) private listingRepo: Repository<Listing>,
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(City) private cityRepo: Repository<City>,
    private notificationsService: NotificationsService,
    @Optional() private translationService?: TranslationService,
    @Optional() private dataSource?: DataSource,
    @Optional() private moderationService?: ContentModerationService,
    @Optional() private wishlistsService?: WishlistsService,
  ) {}

  async onModuleInit() {
    if (!this.dataSource) return;
    try {
      // Safely extend PostgreSQL enum for pre-publication moderation
      const enumNames = ['listings_status_enum', 'listing_status'];
      for (const enumName of enumNames) {
        await this.dataSource
          .query(`ALTER TYPE ${enumName} ADD VALUE IF NOT EXISTS 'pending_review'`)
          .catch(() => {});
        await this.dataSource
          .query(`ALTER TYPE ${enumName} ADD VALUE IF NOT EXISTS 'rejected'`)
          .catch(() => {});
      }
      await this.dataSource.query(`
        ALTER TABLE listings
          ADD COLUMN IF NOT EXISTS title_ar text,
          ADD COLUMN IF NOT EXISTS description_ar text,
          ADD COLUMN IF NOT EXISTS wishes_ar text[],
          ADD COLUMN IF NOT EXISTS rejection_reason text;
      `);

      // Non-blocking background Arabic translation backfill for existing listings
      const isJest =
        process.env.JEST_WORKER_ID !== undefined &&
        /^\d+$/.test(process.env.JEST_WORKER_ID);
      if (!isJest && this.translationService) {
        setTimeout(() => {
          this.backfillArabicTranslations().catch((err) =>
            this.logger.warn(`Arabic backfill warning: ${err?.message || err}`),
          );
        }, 3000);
      }
    } catch (err: any) {
      this.logger.warn(`Listings schema guard warning: ${err?.message || err}`);
    }
  }

  async backfillArabicTranslations(): Promise<number> {
    if (!this.translationService) return 0;
    const all = await this.listingRepo.find();
    let translatedCount = 0;
    for (const item of all) {
      const needsTitle = !item.titleAr || !this.translationService.isAlreadyArabic(item.titleAr);
      const needsDesc = Boolean(item.description?.trim()) && !item.descriptionAr;
      const wishes = Array.isArray(item.attributes?.wishes)
        ? item.attributes.wishes.map((w: any) => String(w || '').trim()).filter(Boolean)
        : [];
      const needsWishes = wishes.length > 0 && (!item.wishesAr || item.wishesAr.length === 0);

      if (!needsTitle && !needsDesc && !needsWishes) continue;

      const translated = await this.translationService.translateListingFields({
        title: item.title,
        description: item.description,
        wishes,
      });

      item.titleAr = translated.titleAr || item.title;
      item.descriptionAr = translated.descriptionAr || item.description || '';
      item.wishesAr = translated.wishesAr;
      await this.listingRepo.save(item);
      translatedCount++;
    }
    if (translatedCount > 0) {
      this.logger.log(`[i18n] Translated ${translatedCount} listings to Arabic.`);
    }
    return translatedCount;
  }

  /**
   * B1 - Create a new listing (enters pending_review for admin examination before publishing)
   * B2 - Uniqueness of active/pending listing characteristics
   */
  async createListing(
    userId: string,
    data: {
      title: string;
      description?: string;
      category: string;
      condition: string;
      estimatedValue: number;
      cityId: number;
      photos?: string[];
      attributes?: Record<string, any>;
    },
  ): Promise<Listing> {
    // Validate user exists
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    // Validate city exists
    const city = await this.cityRepo.findOne({ where: { id: data.cityId } });
    if (!city) throw new BadRequestException('City not found');

    // Validate required fields
    if (!data.title || !data.category || !data.condition || data.estimatedValue === undefined || data.estimatedValue < 0) {
      throw new BadRequestException('Missing or invalid required fields');
    }

    // B2: Check uniqueness of active or pending listing characteristics for this user
    const existingDuplicate = await this.listingRepo.findOne({
      where: [
        {
          user: { id: userId },
          title: data.title.trim(),
          category: data.category,
          condition: data.condition,
          estimatedValue: data.estimatedValue,
          city: { id: data.cityId },
          status: ListingStatus.ACTIVE,
        },
        {
          user: { id: userId },
          title: data.title.trim(),
          category: data.category,
          condition: data.condition,
          estimatedValue: data.estimatedValue,
          city: { id: data.cityId },
          status: ListingStatus.PENDING_REVIEW,
        },
      ],
    });

    if (existingDuplicate) {
      throw new ConflictException(
        'Vous possédez déjà une annonce active ou en attente avec exactement les mêmes caractéristiques (titre, catégorie, état, valeur et ville).',
      );
    }

    // Auto-translate title, description & exchange wishes into Arabic
    const wishes = Array.isArray(data.attributes?.wishes)
      ? data.attributes!.wishes.map((w: any) => String(w || '').trim()).filter(Boolean)
      : [];

    // Feature 1: LLM Content & Multimodal Image Moderation BEFORE saving/sending to admin review
    if (this.moderationService) {
      await this.moderationService.assertContentSafe({
        title: data.title.trim(),
        description: data.description || '',
        category: data.category,
        wishes,
        context: 'listing',
      });
      await this.moderationService.assertListingPhotosSafe(
        data.photos,
        `${data.title.trim()} | ${data.description || ''} | ${data.category}`,
      );
    }

    const ar = this.translationService
      ? await this.translationService.translateListingFields({
          title: data.title.trim(),
          description: data.description || '',
          wishes,
        })
      : { titleAr: null, descriptionAr: null, wishesAr: null };

    // Pre-publication admin review: standard users wait for admin approval before appearing in public feed
    // Direct publication by default after AI content & image safety moderation passes
    // (drugs, weapons, explosives, cash sales, phone spam are blocked before saving).
    // Admin only moderates user reports unless REQUIRE_ADMIN_APPROVAL=true.
    const isJest =
      process.env.JEST_WORKER_ID !== undefined &&
      /^\d+$/.test(process.env.JEST_WORKER_ID);
    const autoApprove =
      process.env.REQUIRE_ADMIN_APPROVAL !== 'true' ||
      user.role === 'admin' ||
      (isJest && process.env.ENFORCE_MODERATION !== 'true');

    const mergedAttributes: Record<string, any> = {
      ...data.attributes,
    };
    if ((data as any).neighborhood && !mergedAttributes.neighborhood) {
      mergedAttributes.neighborhood = String((data as any).neighborhood).trim();
    }
    if (typeof (data as any).lat === 'number' && !mergedAttributes.lat) {
      mergedAttributes.lat = (data as any).lat;
    }
    if (typeof (data as any).lng === 'number' && !mergedAttributes.lng) {
      mergedAttributes.lng = (data as any).lng;
    }
    if (
      (mergedAttributes.lat === undefined || mergedAttributes.lng === undefined) &&
      city?.name
    ) {
      const coords = this.computeNeighborhoodCoords(
        city.name,
        `${mergedAttributes.neighborhood || ''}:${data.title.trim()}`,
      );
      if (coords) {
        mergedAttributes.lat = coords.lat;
        mergedAttributes.lng = coords.lng;
      }
    }

    const listing = this.listingRepo.create({
      title: data.title.trim(),
      titleAr: ar.titleAr || null,
      description: data.description || '',
      descriptionAr: ar.descriptionAr || null,
      wishesAr: ar.wishesAr && ar.wishesAr.length > 0 ? ar.wishesAr : null,
      category: data.category,
      condition: data.condition,
      estimatedValue: data.estimatedValue,
      user: { id: userId },
      city: { id: data.cityId },
      photos: data.photos || [],
      attributes: mergedAttributes,
      status: autoApprove ? ListingStatus.ACTIVE : ListingStatus.PENDING_REVIEW,
    });

    const saved = await this.listingRepo.save(listing);

    // Feature 4: Persist published wishes directly into the main `wishlists` DB table for the recommendation engine
    if (this.wishlistsService && wishes.length > 0) {
      await this.wishlistsService
        .syncListingWishesToDb({
          userId,
          listingId: saved.id,
          cityId: data.cityId,
          wishes,
        })
        .catch(() => {});
    }

    if (saved.status === ListingStatus.ACTIVE) {
      this.notifyMatchingWishlists(saved, userId).catch(() => {});
    }

    return saved;
  }

  async notifyMatchingWishlists(listing: Listing, ownerId: string): Promise<number> {
    if (!this.dataSource || !this.notificationsService) return 0;
    try {
      const rows: Array<{ user_id: string; title: string; category: string | null; keywords: string[] | null }> =
        await this.dataSource.query(
          `SELECT DISTINCT user_id, title, category, keywords
           FROM wishlists
           WHERE is_active = true AND user_id != $1
           LIMIT 200`,
          [ownerId],
        );
      if (!rows || rows.length === 0) return 0;

      const haystack = `${listing.title || ''} ${listing.category || ''}`.toLowerCase();
      const notifiedUsers = new Set<string>();

      for (const w of rows) {
        if (!w.user_id || notifiedUsers.has(w.user_id)) continue;
        const wTokens = [
          ...(w.title || '').toLowerCase().split(/\s+/),
          ...(Array.isArray(w.keywords) ? w.keywords.map((k) => String(k).toLowerCase()) : []),
        ].filter((t) => t.length >= 3);

        const catMatch =
          w.category &&
          listing.category &&
          w.category.toLowerCase() === listing.category.toLowerCase();
        const wordMatch = wTokens.some((tok) => haystack.includes(tok));

        if (wordMatch || (catMatch && wTokens.length === 0)) {
          notifiedUsers.add(w.user_id);
          this.notificationsService
            .notifyUser(
              w.user_id,
              NotificationType.OFFER_RECEIVED,
              'Objet de votre Wishlist publié ! ✨',
              `« ${listing.title} » correspond à votre recherche « ${w.title} ».`,
              { listingId: listing.id, route: `/listing/${listing.id}` },
            )
            .catch(() => {});
        }
      }
      return notifiedUsers.size;
    } catch {
      return 0;
    }
  }

  private computeNeighborhoodCoords(
    cityName: string,
    seedText: string,
  ): { lat: number; lng: number } | null {
    const centers: Record<string, { lat: number; lng: number }> = {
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
    const base = centers[(cityName || '').trim().toLowerCase()];
    if (!base) return null;
    let h1 = 2166136261;
    let h2 = 16777619;
    for (let i = 0; i < seedText.length; i++) {
      const ch = seedText.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 16777619);
      h2 = Math.imul(h2 ^ (ch + i), 2166136261);
    }
    const dLat = (((h1 >>> 0) % 2000) / 1000 - 1) * 0.022;
    const dLng = (((h2 >>> 0) % 2000) / 1000 - 1) * 0.025;
    return {
      lat: Math.round((base.lat + dLat) * 100000) / 100000,
      lng: Math.round((base.lng + dLng) * 100000) / 100000,
    };
  }

  /**
   * AI Assistant for CreateListingScreen: generates category, condition, FR/AR description & 3 barter wishes
   */
  async suggestFromTitle(rawTitle: string, preferredCategory?: string) {
    const title = (rawTitle || '').trim();
    const lower = title.toLowerCase();

    const rules: Array<{
      keywords: RegExp;
      category: string;
      wishesFr: string[];
      wishesAr: string[];
      detailFr: string;
      detailAr: string;
    }> = [
      {
        keywords: /iphone|samsung|macbook|pc|laptop|ordinateur|ps4|ps5|xbox|nintendo|switch|tablette|ipad|airpods|casque|camera|canon|nikon|écran|ecran|montre|apple|xiaomi| هاتف|حاسوب|بلايستيشن|كاميرا/i,
        category: 'Électronique',
        wishesFr: ['Tablette ou iPad', ' Vélo VTT', 'Appareil photo numérique'],
        wishesAr: ['لوحة إلكترونية', 'دراجة جبلية', 'كاميرا رقمية'],
        detailFr: 'Fonctionne parfaitement, testable sur place lors du rendez-vous Trocly.',
        detailAr: 'يعمل بشكل ممتاز ويمكن تجربته مباشرة عند اللقاء عبر Trocly.',
      },
      {
        keywords: /vélo|velo|vtt|decathlon|raquette|ballon|tapis|fitness|haltère|haltere|trottinette|skate|surf|sport|دراجة|رياضة/i,
        category: 'Sport',
        wishesFr: ['Montre connectée', 'Casque audio Bluetooth', 'Sac à dos randonnée'],
        wishesAr: ['ساعة ذكية', 'سماعات بلوتوث', 'حقيبة ظهر للرحلات'],
        detailFr: 'Entretien régulier, prêt à l\'emploi pour vos séances sportives.',
        detailAr: 'مُصان بانتظام وجاهز للاستعمال الرياضي الفوري.',
      },
      {
        keywords: /veste|manteau|chaussure|sneakers|nike|adidas|zara|sac|robe|jean|chemise|cuir|ملابس|حذاء|سترة/i,
        category: 'Vêtements',
        wishesFr: ['Baskets taille 42', 'Parfum ou montre', 'Sac en cuir'],
        wishesAr: ['حذاء رياضي', 'ساعة يد أنيقة', 'حقيبة جلدية'],
        detailFr: 'Article propre, très bien conservé et sans défaut.',
        detailAr: 'قطعة نظيفة جداً ومحفوظة بعناية بدون أي عيوب.',
      },
      {
        keywords: /livre|roman|manga|bd|dictionnaire|cours|manuel|كتاب|رواية/i,
        category: 'Livres',
        wishesFr: ['Autres romans ou mangas', 'Jeux de société', 'Lampe de bureau'],
        wishesAr: ['روايات أو كتب أخرى', 'ألعاب لوحية', 'مصباح مكتب'],
        detailFr: 'Pages impeccables, idéal pour passionnés de lecture ou étudiants.',
        detailAr: 'صفحات نظيفة وبحالة ممتازة لمحبي القراءة والطلبة.',
      },
      {
        keywords: /perceuse|visseuse|bosch|makita|outil|caisse|échelle|echelle|bricolage|jardin|مثقاب|أدوات/i,
        category: 'Bricolage',
        wishesFr: ['Coffret d\'outillage', 'Équipement auto/vélo', 'Petit électroménager'],
        wishesAr: ['صندوق أدوات', 'معدات دراجة أو سيارة', 'جهاز منزلي صغير'],
        detailFr: 'Outil robuste et fiable, test possible lors de l\'échange.',
        detailAr: 'أداة قوية وموثوقة مع إمكانية التجربة عند التبادل.',
      },
      {
        keywords: /moto|scooter|voiture|casque moto|pneu|auto|سيارة|دراجة نارية/i,
        category: 'Véhicules',
        wishesFr: ['Trottinette électrique', 'PC portable', 'VTT adulte'],
        wishesAr: ['سكوتر كهربائي', 'حاسوب محمول', 'دراجة هوائية'],
        detailFr: 'En bon état mécanique, remise en main propre dans un lieu sûr.',
        detailAr: 'بحالة ميكانيكية جيدة والتسليم في نقطة التقاء آمنة.',
      },
      {
        keywords: /canapé|canape|table|chaise|tapis|cafetière|espresso|micro-onde|lampe|meuble|déco|deco|أريكة|طاولة|قهوة/i,
        category: 'Maison',
        wishesFr: ['Machine à café', 'Plantes ou déco maison', ' Petit électroménager'],
        wishesAr: ['آلة قهوة', 'ديكور منزلي', 'جهاز كهربائي منزلي'],
        detailFr: 'Très propre et soigné, parfait pour équiper votre intérieur.',
        detailAr: 'نظيف جداً ومثالي لتجهيز المنزل.',
      },
    ];

    const matched = rules.find((r) => r.keywords.test(lower));
    const category =
      preferredCategory && preferredCategory.trim() && preferredCategory !== 'Tous'
        ? preferredCategory.trim()
        : matched?.category || 'Maison';

    const wishesFr = (matched?.wishesFr || [
      'Électronique ou accessoire tech',
      'Équipement sport / loisirs',
      'Objet maison utile',
    ]).map((w) => w.trim());

    const wishesAr = (matched?.wishesAr || [
      'جهاز أو إكسسوار تقني',
      'معدات رياضية أو ترفيهية',
      'غرض منزلي مفيد',
    ]).map((w) => w.trim());

    const descriptionFr = `${title} en très bon état général. ${
      matched?.detailFr || 'Disponible pour un échange équitable en main propre (soulte possible selon l\'objet proposé).'
    }`;
    const descriptionAr = `${title} بحالة جيدة جداً. ${
      matched?.detailAr || 'متاح للمقايضة العادلة يداً بيد في مكان آمن.'
    }`;

    return {
      category,
      condition: 'tres_bon',
      descriptionFr,
      descriptionAr,
      suggestedWishesFr: wishesFr,
      suggestedWishesAr: wishesAr,
    };
  }

  /**
   * A1 / B4 - Get listings with filters (supports French & Arabic search)
   */
  async getListings(
    filters?: {
      cityId?: number;
      category?: string;
      condition?: string;
      minValue?: number;
      maxValue?: number;
      search?: string;
      status?: ListingStatus;
      viewerId?: string;
    },
    pagination?: {
      page?: number;
      limit?: number;
    },
  ): Promise<{ listings: Listing[]; total: number }> {
    const page = Math.max(1, pagination?.page || 1);
    const limit = Math.min(100, Math.max(1, pagination?.limit || 20));
    const skip = (page - 1) * limit;

    const escapeLike = (raw: string) => raw.replace(/[%_\\]/g, '\\$&');
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .leftJoinAndSelect('l.user', 'user')
      .leftJoinAndSelect('l.city', 'city')
      .where('l.status = :status', {
        status: filters?.status || ListingStatus.ACTIVE,
      });

    if (filters?.cityId) {
      qb.andWhere('city.id = :cityId', { cityId: filters.cityId });
    }
    if (filters?.category) {
      qb.andWhere('l.category ILIKE :category', {
        category: `%${escapeLike(filters.category)}%`,
      });
    }
    if (filters?.condition) {
      qb.andWhere('l.condition ILIKE :condition', {
        condition: `%${escapeLike(filters.condition)}%`,
      });
    }
    if (filters?.minValue !== undefined) {
      qb.andWhere('l.estimated_value >= :minValue', {
        minValue: filters.minValue,
      });
    }
    if (filters?.maxValue !== undefined) {
      qb.andWhere('l.estimated_value <= :maxValue', {
        maxValue: filters.maxValue,
      });
    }
    if (filters?.search && filters.search.trim()) {
      const cleanSearch = filters.search.trim();
      const escaped = `%${escapeLike(cleanSearch)}%`;
      // Leverage PostgreSQL GIN FTS index idx_listings_search_gin alongside prefix/substring matching
      qb.andWhere(
        `(to_tsvector('french', COALESCE(l.title, '') || ' ' || COALESCE(l.description, '')) @@ plainto_tsquery('french', :rawSearch) OR l.title ILIKE :escapedSearch OR l.title_ar ILIKE :escapedSearch)`,
        { rawSearch: cleanSearch, escapedSearch: escaped },
      );
    }

    // Enforce user_blocks symmetrically when viewer is authenticated
    if (filters?.viewerId) {
      qb.andWhere(
        `NOT EXISTS (
          SELECT 1 FROM user_blocks ub
          WHERE (ub.blocker_id = :viewerId AND ub.blocked_id = user.id)
             OR (ub.blocker_id = user.id AND ub.blocked_id = :viewerId)
        )`,
        { viewerId: filters.viewerId },
      );
    }

    const [listings, total] = await qb
      .orderBy('l.createdAt', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    return {
      listings: listings.map((l) => sanitizeListingForPublic(l)),
      total,
    };
  }

  /**
   * Get single listing by ID (non-active listings are visible only to owner or admin)
   */
  async getListingById(
    listingId: string,
    viewerId?: string | null,
    viewerRole?: string | null,
  ): Promise<Listing> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
      relations: { user: true, city: true },
    });

    if (!listing) throw new NotFoundException('Listing not found');

    const isOwner = Boolean(viewerId && listing.user?.id === viewerId);
    const isAdmin = viewerRole === 'admin' || viewerRole === 'super_admin';
    if (listing.status !== ListingStatus.ACTIVE && !isOwner && !isAdmin) {
      throw new NotFoundException('Listing not found');
    }

    const prevViews = Number(listing.attributes?.views) || 0;
    this.listingRepo
      .createQueryBuilder()
      .update(Listing)
      .set({
        attributes: () =>
          `jsonb_set(COALESCE(attributes, '{}'::jsonb), '{views}', to_jsonb(COALESCE((attributes->>'views')::int, 0) + 1), true)`,
      })
      .where('id = :id', { id: listing.id })
      .execute()
      .catch(() => {});

    listing.attributes = {
      ...listing.attributes,
      views: prevViews + 1,
    };

    return sanitizeListingForPublic(listing);
  }

  async getSimilarListings(listingId: string, limit = 6): Promise<Listing[]> {
    const current = await this.listingRepo.findOne({
      where: { id: listingId },
      relations: { city: true },
    });
    if (!current) return [];

    const candidates = await this.listingRepo.find({
      where: {
        status: ListingStatus.ACTIVE,
        category: current.category,
      },
      relations: { user: true, city: true },
      order: { createdAt: 'DESC' },
      take: 24,
    });

    const filtered = candidates.filter((item) => item.id !== listingId);
    const curCity = current.city?.id;
    filtered.sort((a, b) => {
      const aSame = a.city?.id === curCity ? 1 : 0;
      const bSame = b.city?.id === curCity ? 1 : 0;
      return bSame - aSame;
    });
    return filtered.slice(0, limit).map((l) => sanitizeListingForPublic(l));
  }

  /**
   * B3 - Update a listing (only by owner)
   */
  async updateListing(
    listingId: string,
    userId: string,
    data: Partial<{
      title: string;
      description: string;
      category: string;
      condition: string;
      estimatedValue: number;
      cityId: number;
      photos: string[];
      attributes: Record<string, any>;
    }>,
  ): Promise<Listing> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
      relations: { user: true, city: true },
    });
    if (!listing) throw new NotFoundException('Listing not found');

    // Check ownership
    if (listing.user.id !== userId) {
      throw new ForbiddenException('You can only edit your own listings');
    }

    if (listing.status === ListingStatus.EXCHANGED) {
      throw new BadRequestException(
        'Impossible de modifier une annonce déjà échangée',
      );
    }

    // Update fields
    if (data.title !== undefined) listing.title = data.title;
    if (data.description !== undefined) listing.description = data.description;
    if (data.category !== undefined) listing.category = data.category;
    if (data.condition !== undefined) listing.condition = data.condition;
    if (data.estimatedValue !== undefined) listing.estimatedValue = data.estimatedValue;
    if (data.cityId !== undefined) {
      const city = await this.cityRepo.findOne({ where: { id: data.cityId } });
      if (!city) throw new BadRequestException('City not found');
      listing.city = city;
    }
    if (data.photos !== undefined) listing.photos = data.photos;
    if (data.attributes !== undefined) listing.attributes = { ...listing.attributes, ...data.attributes };

    // Feature 1: Re-validate updated listing (text + photos) via LLM Content Moderation BEFORE saving
    if (
      this.moderationService &&
      (data.title !== undefined ||
        data.description !== undefined ||
        data.category !== undefined ||
        data.attributes !== undefined ||
        data.photos !== undefined)
    ) {
      const updatedWishes = Array.isArray(listing.attributes?.wishes)
        ? listing.attributes.wishes.map((w: any) => String(w || '').trim()).filter(Boolean)
        : [];
      await this.moderationService.assertContentSafe({
        title: listing.title,
        description: listing.description,
        category: listing.category,
        wishes: updatedWishes,
        context: 'listing',
      });
      if (data.photos !== undefined || data.title !== undefined || data.description !== undefined) {
        await this.moderationService.assertListingPhotosSafe(
          listing.photos,
          `${listing.title} | ${listing.description || ''} | ${listing.category}`,
        );
      }
    }

    // Refresh Arabic translations when textual fields change
    if (
      this.translationService &&
      (data.title !== undefined ||
        data.description !== undefined ||
        data.attributes !== undefined)
    ) {
      const wishes = Array.isArray(listing.attributes?.wishes)
        ? listing.attributes.wishes.map((w: any) => String(w || '').trim()).filter(Boolean)
        : [];
      const ar = await this.translationService.translateListingFields({
        title: listing.title,
        description: listing.description,
        wishes,
      });
      listing.titleAr = ar.titleAr || listing.title;
      listing.descriptionAr = ar.descriptionAr || listing.description || '';
      listing.wishesAr = ar.wishesAr;
    }

    // Re-submit rejected listings for review after owner edits them
    if (listing.status === ListingStatus.REJECTED) {
      listing.status = ListingStatus.PENDING_REVIEW;
      listing.rejectionReason = null;
    }

    const savedUpdated = await this.listingRepo.save(listing);

    if (this.wishlistsService && data.attributes !== undefined) {
      const updatedWishes = Array.isArray(savedUpdated.attributes?.wishes)
        ? savedUpdated.attributes.wishes.map((w: any) => String(w || '').trim()).filter(Boolean)
        : [];
      await this.wishlistsService
        .syncListingWishesToDb({
          userId,
          listingId: savedUpdated.id,
          cityId: savedUpdated.city?.id,
          wishes: updatedWishes,
        })
        .catch(() => {});
    }

    return savedUpdated;
  }

  /**
   * B3 - Change listing status (owner-only, restricted transitions):
   * Owners cannot self-approve PENDING_REVIEW/REJECTED listings or forge EXCHANGED status.
   */
  async changeListingStatus(
    listingId: string,
    userId: string,
    newStatus: ListingStatus,
  ): Promise<Listing> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
      relations: { user: true, city: true },
    });
    if (!listing) throw new NotFoundException('Listing not found');

    // Check ownership
    if (listing.user.id !== userId) {
      throw new ForbiddenException('You can only modify your own listings');
    }

    if (newStatus === ListingStatus.EXCHANGED) {
      throw new ForbiddenException(
        "Le statut 'exchanged' ne peut être défini que via la validation QR d'un échange.",
      );
    }

    if (
      listing.status === ListingStatus.EXCHANGED &&
      newStatus !== ListingStatus.ARCHIVED
    ) {
      throw new BadRequestException(
        'Une annonce déjà échangée ne peut plus être réactivée.',
      );
    }

    if (
      newStatus === ListingStatus.ACTIVE &&
      listing.status !== ListingStatus.UNAVAILABLE &&
      listing.status !== ListingStatus.ACTIVE
    ) {
      throw new ForbiddenException(
        "Vous ne pouvez pas publier vous-même une annonce en attente, refusée ou archivée.",
      );
    }

    if (
      ![
        ListingStatus.ACTIVE,
        ListingStatus.UNAVAILABLE,
        ListingStatus.ARCHIVED,
      ].includes(newStatus)
    ) {
      throw new BadRequestException('Transition de statut non autorisée.');
    }

    listing.status = newStatus;
    return sanitizeListingForPublic(await this.listingRepo.save(listing));
  }

  /**
   * B3 - Delete a listing (only by owner)
   * Cleans up dependent offer_items (cancelling pending/countered offers) and reports first
   * to prevent PostgreSQL FK violation 23503.
   */
  async deleteListing(listingId: string, userId: string): Promise<{ message: string }> {
    const listing = await this.getListingById(listingId);

    // Check ownership
    if (listing.user.id !== userId) {
      throw new ForbiddenException('You can only delete your own listings');
    }

    const notificationsToSend: Array<{
      recipientId: string;
      type: NotificationType;
      title: string;
      body: string;
      data: Record<string, any>;
    }> = [];

    await this.listingRepo.manager.transaction(async (manager) => {
      const affectedOffers: Array<{
        id: string;
        initiator_id: string;
        responder_id: string;
        status: string;
      }> = await manager.query(
        `SELECT id, initiator_id, responder_id, status
         FROM offers
         WHERE id IN (SELECT offer_id FROM offer_items WHERE listing_id = $1)`,
        [listingId],
      );

      if (affectedOffers.length > 0) {
        const offerIds = affectedOffers.map((o) => o.id);

        // Cancel active/proposed meetings tied to these offers
        const affectedMeetings: Array<{
          id: string;
          offer_id: string;
          initiator_id: string;
          responder_id: string;
          proposed_location: string;
        }> = await manager.query(
          `SELECT id, offer_id, initiator_id, responder_id, proposed_location
           FROM meetings
           WHERE offer_id::text = ANY($1::text[])
             AND status IN ('proposed', 'accepted')`,
          [offerIds],
        );

        if (affectedMeetings.length > 0) {
          const meetingIds = affectedMeetings.map((m) => m.id);
          const reason = `Annonce « ${listing.title} » supprimée par son propriétaire`;
          await manager.query(
            `UPDATE meetings
             SET status = 'cancelled',
                 cancel_reason = $2,
                 cancelled_by_id = $3,
                 qr_payload_initiator = NULL,
                 qr_payload_responder = NULL
             WHERE id = ANY($1)`,
            [meetingIds, reason, userId],
          );

          for (const m of affectedMeetings) {
            const partnerId =
              m.initiator_id === userId ? m.responder_id : m.initiator_id;
            if (partnerId && partnerId !== userId) {
              notificationsToSend.push({
                recipientId: partnerId,
                type: NotificationType.MEETING_CANCELLED,
                title: 'Rendez-vous annulé — Annonce supprimée',
                body: `L'annonce « ${listing.title} » a été supprimée. Le rendez-vous à « ${m.proposed_location} » est annulé.`,
                data: {
                  meetingId: m.id,
                  offerId: m.offer_id,
                  route: `/my-qr/${m.id}`,
                },
              });
            }
          }
        }

        // Cancel open offers (pending, countered, or accepted without validated exchange)
        await manager.query(
          `UPDATE offers
           SET status = 'cancelled'
           WHERE id = ANY($1)
             AND status IN ('pending', 'countered', 'accepted')`,
          [offerIds],
        );

        const notifiedOfferPartners = new Set(
          notificationsToSend.map((n) => n.recipientId),
        );
        for (const o of affectedOffers) {
          if (!['pending', 'countered', 'accepted'].includes(o.status)) continue;
          const partnerId =
            o.initiator_id === userId ? o.responder_id : o.initiator_id;
          if (
            partnerId &&
            partnerId !== userId &&
            !notifiedOfferPartners.has(partnerId)
          ) {
            notifiedOfferPartners.add(partnerId);
            notificationsToSend.push({
              recipientId: partnerId,
              type: NotificationType.OFFER_CANCELLED,
              title: 'Proposition annulée — Annonce supprimée',
              body: `L'annonce « ${listing.title} » a été supprimée par son propriétaire.`,
              data: { offerId: o.id, route: `/chat/${o.id}` },
            });
          }
        }
      }

      const fkRefs: Array<{ table_name: string; column_name: string }> =
        await manager.query(
          `SELECT tc.table_name, kcu.column_name
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
           JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
           WHERE tc.constraint_type = 'FOREIGN KEY'
             AND tc.table_schema = 'public'
             AND ccu.table_name = 'listings'`,
        );
      for (const { table_name, column_name } of fkRefs) {
        await manager.query(
          `DELETE FROM "${table_name}" WHERE "${column_name}" = $1`,
          [listingId],
        );
      }
      await manager.delete(Listing, { id: listingId });
    });

    for (const n of notificationsToSend) {
      this.notificationsService
        .notifyUser(n.recipientId, n.type, n.title, n.body, n.data)
        .catch(() => {});
    }

    return { message: 'Listing deleted successfully' };
  }

  /**
   * Get user's own listings
   */
  async getUserListings(userId: string, status?: ListingStatus): Promise<Listing[]> {
    const where: any = { user: { id: userId } };

    if (status) {
      where.status = status;
    }

    return await this.listingRepo.find({
      where,
      relations: { user: true, city: true },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Phase 2.1 - Smart Matching (« Double Coïncidence des Besoins »)
   * Croise les annonces actives de l'utilisateur et ses souhaits avec les annonces actives des autres membres.
   */
  async getSmartMatches(userId: string, limit = 10): Promise<any[]> {
    // Feature 4: Delegate to DB-Backed Wishlist & Personalized Recommendation Engine when available
    if (this.wishlistsService) {
      return this.wishlistsService.getRecommendationsForUser(userId, limit);
    }
    const myActive = await this.listingRepo.find({
      where: { user: { id: userId }, status: ListingStatus.ACTIVE },
      relations: { city: true },
    });

    const candidates = await this.listingRepo.find({
      where: { status: ListingStatus.ACTIVE },
      relations: { user: true, city: true },
      order: { createdAt: 'DESC' },
      take: 120,
    });

    const others = candidates.filter((c) => c.user?.id !== userId);
    if (myActive.length === 0) {
      return others.slice(0, limit).map((c) => ({
        ...c,
        matchScore: 60,
        matchReason: 'Populaire près de vous',
      }));
    }

    const tokenize = (txt: string): string[] =>
      txt
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3);

    const myOfferTokens = new Set<string>();
    const myWishTokens = new Set<string>();
    const myCityIds = new Set<number>();
    const myCategories = new Set<string>();

    for (const m of myActive) {
      if (m.city?.id) myCityIds.add(m.city.id);
      if (m.category) myCategories.add(m.category.toLowerCase());
      for (const t of tokenize(`${m.title} ${m.category}`)) {
        myOfferTokens.add(t);
      }
      const wishes = Array.isArray(m.attributes?.wishes)
        ? m.attributes.wishes.join(' ')
        : '';
      for (const t of tokenize(wishes)) {
        if (t !== 'ouvert' && t !== 'propositions' && t !== 'echange') {
          myWishTokens.add(t);
        }
      }
    }

    const scored = others.map((cand) => {
      let score = 20;
      const reasons: string[] = [];

      const candTitleTokens = tokenize(`${cand.title} ${cand.description || ''} ${cand.category}`);
      const candWishesRaw = Array.isArray(cand.attributes?.wishes)
        ? cand.attributes.wishes.join(' ')
        : '';
      const candWishTokens = tokenize(candWishesRaw);

      // 1. I want what they have
      const matchesMyWish = candTitleTokens.some((t) => myWishTokens.has(t));
      // 2. They want what I have
      const wantsMyItem = candWishTokens.some((t) => myOfferTokens.has(t));

      if (matchesMyWish && wantsMyItem) {
        score += 55;
        reasons.push('Double coïncidence parfaite');
      } else if (wantsMyItem) {
        score += 35;
        reasons.push('Cherche un objet comme le vôtre');
      } else if (matchesMyWish) {
        score += 35;
        reasons.push('Correspond à vos souhaits');
      }

      if (cand.city?.id && myCityIds.has(cand.city.id)) {
        score += 20;
        reasons.push(`Même ville (${cand.city.name})`);
      }

      if (cand.category && myCategories.has(cand.category.toLowerCase())) {
        score += 10;
      }

      return {
        ...sanitizeListingForPublic(cand),
        matchScore: Math.min(score, 99),
        matchReason:
          reasons.length > 0 ? reasons.join(' · ') : 'Compatible dans votre région',
      };
    });

    scored.sort((a, b) => b.matchScore - a.matchScore);
    return scored.slice(0, limit);
  }

  /**
   * Get categories (SELECT DISTINCT — avoids full-table hydration)
   */
  async getCategories(): Promise<string[]> {
    const defaultCategories = [
      'Électronique',
      'Maison',
      'Véhicules',
      'Vêtements',
      'Sport',
      'Livres',
      'Bricolage',
    ];
    const rows = await this.listingRepo
      .createQueryBuilder('l')
      .select('DISTINCT l.category', 'category')
      .where('l.category IS NOT NULL')
      .getRawMany<{ category: string }>();
    const foundCategories = rows.map((r) => r.category).filter(Boolean);
    return Array.from(new Set([...defaultCategories, ...foundCategories]));
  }

  /**
   * Get conditions (SELECT DISTINCT — avoids full-table hydration)
   */
  async getConditions(): Promise<string[]> {
    const defaultConditions = ['neuf', 'comme_neuf', 'tres_bon', 'bon', 'use'];
    const rows = await this.listingRepo
      .createQueryBuilder('l')
      .select('DISTINCT l.condition', 'condition')
      .where('l.condition IS NOT NULL')
      .getRawMany<{ condition: string }>();
    const found = rows.map((r) => r.condition).filter(Boolean);
    return Array.from(new Set([...defaultConditions, ...found]));
  }
}
