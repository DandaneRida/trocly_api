import {
  Injectable,
  OnModuleInit,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Wishlist } from './wishlist.entity';
import { Listing, ListingStatus } from '../listings/listing.entity';
import { Favorite } from '../favorites/favorite.entity';
import { User } from '../users/user.entity';
import { ContentModerationService } from '../common/content-moderation.service';
import { TranslationService } from '../common/translation.service';
import { sanitizeListingForPublic } from '../common/security.util';

@Injectable()
export class WishlistsService implements OnModuleInit {
  private readonly logger = new Logger(WishlistsService.name);

  constructor(
    @InjectRepository(Wishlist) private wishlistRepo: Repository<Wishlist>,
    @InjectRepository(Listing) private listingRepo: Repository<Listing>,
    @InjectRepository(Favorite) private favRepo: Repository<Favorite>,
    @InjectRepository(User) private userRepo: Repository<User>,
    @Optional() private moderationService?: ContentModerationService,
    @Optional() private translationService?: TranslationService,
    @Optional() private dataSource?: DataSource,
  ) {}

  async onModuleInit() {
    if (!this.dataSource) return;
    try {
      await this.dataSource.query(`
        CREATE TABLE IF NOT EXISTS wishlists (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title varchar(200) NOT NULL,
          title_ar text,
          category varchar(80),
          preferred_condition varchar(40),
          city_id int REFERENCES cities(id) ON DELETE SET NULL,
          keywords text[] NOT NULL DEFAULT '{}',
          priority int NOT NULL DEFAULT 2,
          source_listing_id uuid REFERENCES listings(id) ON DELETE CASCADE,
          is_active boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_wishlists_user_active
          ON wishlists (user_id, is_active, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_wishlists_keywords_gin
          ON wishlists USING GIN (keywords);
      `);

      // Automatically backfill existing listings' attributes.wishes into the wishlists table
      const isJest =
        process.env.JEST_WORKER_ID !== undefined &&
        /^\d+$/.test(process.env.JEST_WORKER_ID);
      if (!isJest) {
        setTimeout(() => {
          this.backfillFromListings().catch((err) =>
            this.logger.debug(`Wishlist backfill note: ${err?.message || err}`),
          );
        }, 2500);
      }
    } catch (err: any) {
      this.logger.warn(`Wishlists schema guard warning: ${err?.message || err}`);
    }
  }

  extractKeywords(text: string): string[] {
    const stopWords = new Set([
      'ouvert',
      'propositions',
      'echange',
      'troc',
      'contre',
      'pour',
      'avec',
      'dans',
      'une',
      'des',
      'les',
      'aux',
      'bon',
      'etat',
    ]);
    return Array.from(
      new Set(
        (text || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .split(/[^a-z0-9\u0600-\u06FF]+/)
          .filter((w) => w.length >= 3 && !stopWords.has(w)),
      ),
    );
  }

  async backfillFromListings(): Promise<number> {
    const listings = await this.listingRepo.find({
      where: { status: ListingStatus.ACTIVE },
      relations: { user: true, city: true },
    });
    let created = 0;
    for (const l of listings) {
      if (!l.user?.id) continue;
      const wishes: string[] = Array.isArray(l.attributes?.wishes)
        ? l.attributes.wishes
            .map((w: any) => String(w || '').trim())
            .filter(
              (w: string) =>
                w.length >= 3 &&
                !w.toLowerCase().includes('ouvert aux propositions') &&
                !w.toLowerCase().includes('échange ouvert'),
            )
        : [];
      if (wishes.length === 0) continue;

      const existingCount = await this.wishlistRepo.count({
        where: { sourceListingId: l.id },
      });
      if (existingCount > 0) continue;

      for (const wishTitle of wishes) {
        const keywords = this.extractKeywords(`${wishTitle} ${l.category || ''}`);
        const titleAr = this.translationService
          ? await this.translationService.translateToArabic(wishTitle)
          : null;
        await this.wishlistRepo.save(
          this.wishlistRepo.create({
            userId: l.user.id,
            title: wishTitle.slice(0, 200),
            titleAr,
            category: null,
            preferredCondition: null,
            cityId: l.city?.id || null,
            keywords,
            priority: 2,
            sourceListingId: l.id,
            isActive: true,
          }),
        );
        created++;
      }
    }
    if (created > 0) {
      this.logger.log(`[Wishlists] Synced ${created} published listing wishes into DB.`);
    }
    return created;
  }

  /**
   * Automatically syncs a published listing's wishes into the `wishlists` DB table.
   */
  async syncListingWishesToDb(params: {
    userId: string;
    listingId: string;
    cityId?: number | null;
    wishes?: string[];
  }): Promise<void> {
    await this.wishlistRepo.delete({ sourceListingId: params.listingId });

    const validWishes = (params.wishes || [])
      .map((w) => String(w || '').trim())
      .filter(
        (w) =>
          w.length >= 3 &&
          !w.toLowerCase().includes('ouvert aux propositions') &&
          !w.toLowerCase().includes('échange ouvert'),
      );

    for (const wish of validWishes) {
      const keywords = this.extractKeywords(wish);
      const titleAr = this.translationService
        ? await this.translationService.translateToArabic(wish)
        : null;
      await this.wishlistRepo.save(
        this.wishlistRepo.create({
          userId: params.userId,
          title: wish.slice(0, 200),
          titleAr,
          category: null,
          preferredCondition: null,
          cityId: params.cityId || null,
          keywords,
          priority: 2,
          sourceListingId: params.listingId,
          isActive: true,
        }),
      );
    }
  }

  async createWishlistItem(
    userId: string,
    data: {
      title: string;
      category?: string;
      preferredCondition?: string;
      cityId?: number;
      priority?: number;
    },
  ): Promise<Wishlist> {
    const title = (data.title || '').trim();
    if (title.length < 2) {
      throw new BadRequestException(
        'Veuillez indiquer ce que vous recherchez (au moins 2 caractères).',
      );
    }

    // Validate via LLM Content Moderation before saving to DB
    if (this.moderationService) {
      await this.moderationService.assertContentSafe({
        title,
        category: data.category,
        context: 'wishlist',
      });
    }

    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: { city: true },
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable');

    const titleAr = this.translationService
      ? await this.translationService.translateToArabic(title)
      : null;

    const keywords = this.extractKeywords(`${title} ${data.category || ''}`);

    const created = this.wishlistRepo.create({
      userId,
      title: title.slice(0, 200),
      titleAr,
      category: data.category?.trim() || null,
      preferredCondition: data.preferredCondition?.trim() || null,
      cityId: data.cityId ?? user.city?.id ?? null,
      keywords,
      priority: Math.min(3, Math.max(1, Number(data.priority || 2))),
      sourceListingId: null,
      isActive: true,
    });

    return this.wishlistRepo.save(created);
  }

  async getUserWishlists(userId: string): Promise<Wishlist[]> {
    return this.wishlistRepo.find({
      where: { userId, isActive: true },
      relations: { city: true },
      order: { priority: 'DESC', createdAt: 'DESC' },
    });
  }

  async deleteWishlistItem(userId: string, id: string): Promise<{ deleted: boolean }> {
    const item = await this.wishlistRepo.findOne({ where: { id } });
    if (!item) throw new NotFoundException('Souhait introuvable');
    if (item.userId !== userId) {
      throw new ForbiddenException('Vous ne pouvez supprimer que vos propres souhaits');
    }
    await this.wishlistRepo.remove(item);
    return { deleted: true };
  }

  /**
   * Personalized Recommendation Engine powered by:
   * 1) User's DB-backed `wishlists` (keywords, categories, priority, preferredCondition)
   * 2) Reciprocal Double Coincidence (other users' DB `wishlists` matching my active listings!)
   * 3) Behavioral Favorites affinity (`favorites` table categories)
   * 4) City / regional proximity
   */
  async getRecommendationsForUser(userId: string, limit = 12): Promise<any[]> {
    const [myWishlists, myListings, myFavorites, allOtherWishlists, candidates, me] =
      await Promise.all([
        this.wishlistRepo.find({ where: { userId, isActive: true } }),
        this.listingRepo.find({
          where: { user: { id: userId }, status: ListingStatus.ACTIVE },
          relations: { city: true },
        }),
        this.favRepo.find({
          where: { userId },
          relations: { listing: true },
          take: 40,
        }),
        this.wishlistRepo.find({ where: { isActive: true }, take: 300 }),
        this.listingRepo.find({
          where: { status: ListingStatus.ACTIVE },
          relations: { user: true, city: true },
          order: { createdAt: 'DESC' },
          take: 150,
        }),
        this.userRepo.findOne({ where: { id: userId }, relations: { city: true } }),
      ]);

    const others = candidates.filter((c) => c.user?.id !== userId);
    if (others.length === 0) return [];

    // Precompute user's offered tokens (for reciprocal matching)
    const myOfferedTokens = new Set<string>();
    for (const l of myListings) {
      for (const tok of this.extractKeywords(`${l.title} ${l.category} ${l.description || ''}`)) {
        myOfferedTokens.add(tok);
      }
    }

    // Map sellerId -> their DB wishlist tokens
    const sellerWishTokens = new Map<string, Set<string>>();
    for (const w of allOtherWishlists) {
      if (w.userId === userId) continue;
      const set = sellerWishTokens.get(w.userId) || new Set<string>();
      for (const kw of w.keywords || this.extractKeywords(w.title)) {
        set.add(kw);
      }
      sellerWishTokens.set(w.userId, set);
    }

    // Favorite categories behavioral profile
    const favCategoryWeights = new Map<string, number>();
    for (const fav of myFavorites) {
      const cat = fav.listing?.category?.toLowerCase();
      if (cat) {
        favCategoryWeights.set(cat, (favCategoryWeights.get(cat) || 0) + 1);
      }
    }

    const myCityId = me?.city?.id;

    const scored = others.map((cand) => {
      let score = 18;
      const reasons: string[] = [];
      let matchedWishlistTitle: string | null = null;

      const candTokens = new Set(
        this.extractKeywords(`${cand.title} ${cand.description || ''} ${cand.category}`),
      );
      const candCatLower = (cand.category || '').toLowerCase();

      // Signal 1: Direct match against user's DB-backed Wishlists (+45 max)
      let bestWishScore = 0;
      for (const wish of myWishlists) {
        let wScore = 0;
        const wishTokens =
          wish.keywords && wish.keywords.length > 0
            ? wish.keywords
            : this.extractKeywords(wish.title);

        let tokenHits = 0;
        for (const wt of wishTokens) {
          for (const ct of candTokens) {
            if (ct === wt || (wt.length >= 4 && (ct.includes(wt) || wt.includes(ct)))) {
              tokenHits++;
              break;
            }
          }
        }

        if (tokenHits > 0) {
          wScore += Math.min(35, tokenHits * 20);
        }
        if (wish.category && wish.category.toLowerCase() === candCatLower) {
          wScore += 14;
        }
        if (
          wish.preferredCondition &&
          wish.preferredCondition.toLowerCase() === (cand.condition || '').toLowerCase()
        ) {
          wScore += 6;
        }
        // Priority boost (1 = 0.9x, 2 = 1.0x, 3 = 1.2x)
        const priorityMult = wish.priority >= 3 ? 1.2 : wish.priority <= 1 ? 0.9 : 1.0;
        wScore = Math.round(wScore * priorityMult);

        if (wScore > bestWishScore) {
          bestWishScore = wScore;
          matchedWishlistTitle = wish.title;
        }
      }

      if (bestWishScore > 0) {
        score += Math.min(48, bestWishScore);
        if (matchedWishlistTitle) {
          reasons.push(`Souhait « ${matchedWishlistTitle} »`);
        }
      }

      // Signal 2: Reciprocal DB Wishlist Match (Seller wants something I offer! +28 pts)
      const sellerWants = cand.user?.id ? sellerWishTokens.get(cand.user.id) : undefined;
      let reciprocalHit = false;
      if (sellerWants && myOfferedTokens.size > 0) {
        for (const sw of sellerWants) {
          if (myOfferedTokens.has(sw)) {
            reciprocalHit = true;
            break;
          }
        }
      }
      // Also check candidate's inline attributes.wishes
      if (!reciprocalHit && myOfferedTokens.size > 0 && Array.isArray(cand.attributes?.wishes)) {
        const inlineTokens = this.extractKeywords(cand.attributes.wishes.join(' '));
        reciprocalHit = inlineTokens.some((t) => myOfferedTokens.has(t));
      }

      if (reciprocalHit) {
        score += 28;
        reasons.push(
          bestWishScore > 0
            ? 'Double coïncidence parfaite !'
            : 'Cherche un objet que vous possédez',
        );
      }

      // Signal 3: Behavioral Favorites Category Affinity (+12 max)
      const favCount = favCategoryWeights.get(candCatLower) || 0;
      if (favCount > 0) {
        score += Math.min(12, favCount * 5);
        if (reasons.length === 0) {
          reasons.push(`Catégorie appréciée (${cand.category})`);
        }
      }

      // Signal 4: City proximity (+15 pts)
      if (myCityId && cand.city?.id === myCityId) {
        score += 15;
        reasons.push(`À ${cand.city.name}`);
      }

      return {
        ...sanitizeListingForPublic(cand),
        matchScore: Math.min(99, score),
        matchedWishlistTitle,
        matchReason:
          reasons.length > 0
            ? reasons.join(' · ')
            : `Populaire à ${cand.city?.name || 'proximité'}`,
      };
    });

    scored.sort((a, b) => b.matchScore - a.matchScore);
    return scored.slice(0, limit);
  }
}
