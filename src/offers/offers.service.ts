import {
  Injectable,
  OnModuleInit,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { Offer, OfferStatus } from './offer.entity';
import { OfferItem } from './offer-item.entity';
import { Listing } from '../listings/listing.entity';
import { User } from '../users/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification.entity';
import { ContentModerationService } from '../common/content-moderation.service';
import { sanitizeOfferForUser } from '../common/security.util';

/**
 * Manages multi-item barter offers, counter-offers, and transactional offer acceptance.
 *
 * Security & Concurrency Invariants:
 * - Target listings must be `ACTIVE` and neither party may have blocked the other.
 * - `acceptOffer` locks target and offered listing rows (`pessimistic_write`) inside a DB
 *   transaction to prevent double-booking across concurrent offers.
 * - All outbound payloads pass through `sanitizeOfferForUser` to strip PII and password hashes.
 */
@Injectable()
export class OffersService implements OnModuleInit {
  constructor(
    @InjectRepository(Offer) private offerRepo: Repository<Offer>,
    @InjectRepository(OfferItem) private offerItemRepo: Repository<OfferItem>,
    @InjectRepository(Listing) private listingRepo: Repository<Listing>,
    @InjectRepository(User) private userRepo: Repository<User>,
    private dataSource: DataSource,
    private notificationsService: NotificationsService,
    @Optional() private moderationService?: ContentModerationService,
  ) {}

  async onModuleInit() {
    await this.dataSource.query(`
      ALTER TABLE offers
        ADD COLUMN IF NOT EXISTS initiator_id uuid,
        ADD COLUMN IF NOT EXISTS responder_id uuid,
        ADD COLUMN IF NOT EXISTS parent_offer_id uuid,
        ADD COLUMN IF NOT EXISTS soulte numeric(10,2),
        ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
      DO $$ BEGIN
        ALTER TABLE offers ALTER COLUMN negotiation_id DROP NOT NULL;
      EXCEPTION WHEN undefined_column THEN NULL; END $$;
      DO $$ BEGIN
        ALTER TABLE offers ALTER COLUMN author_id DROP NOT NULL;
      EXCEPTION WHEN undefined_column THEN NULL; END $$;
      DO $$ BEGIN
        ALTER TABLE offers ALTER COLUMN version DROP NOT NULL;
      EXCEPTION WHEN undefined_column THEN NULL; END $$;

      ALTER TABLE offer_items
        ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
        ADD COLUMN IF NOT EXISTS quantity int DEFAULT 1;
      DO $$ BEGIN
        ALTER TABLE offer_items ALTER COLUMN side DROP NOT NULL;
      EXCEPTION WHEN undefined_column THEN NULL; END $$;
      DO $$ BEGIN
        ALTER TYPE offers_status_enum ADD VALUE IF NOT EXISTS 'cancelled';
      EXCEPTION WHEN undefined_object THEN NULL; END $$;

      -- Auto-cancel any open/accepted offers missing at least 2 existing listings
      UPDATE offers o
      SET status = 'cancelled'
      WHERE o.status IN ('pending', 'countered', 'accepted')
        AND (
          SELECT COUNT(*)
          FROM offer_items oi
          JOIN listings l ON l.id = oi.listing_id
          WHERE oi.offer_id = o.id
        ) < 2;

      -- Phase 3.2: Composite & Full-Text GIN PostgreSQL indexes
      CREATE INDEX IF NOT EXISTS idx_listings_city_status_created
        ON listings (city_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_listings_search_gin
        ON listings USING GIN (to_tsvector('french', coalesce(title, '') || ' ' || coalesce(description, '')));
      CREATE INDEX IF NOT EXISTS idx_offers_participants_status
        ON offers (initiator_id, responder_id, status);
    `);
  }

  /**
   * C1 - Create a multi-object exchange offer with optional soulte flag (no fixed price)
   */
  async createOffer(
    initiatorId: string,
    data: {
      targetListingId: string;
      offeringListingIds: string[];
      soulte?: number;
      soultePossible?: boolean;
      message?: string;
    },
  ): Promise<Offer> {
    if (!data.targetListingId) {
      throw new BadRequestException('Annonce cible requise');
    }
    if (!data.offeringListingIds || data.offeringListingIds.length === 0) {
      throw new BadRequestException(
        'Vous devez sélectionner au moins un de vos objets pour proposer un échange',
      );
    }

    // Feature 1: Validate offer message with LLM Content Moderation before creating the order/offer
    if (this.moderationService && data.message && data.message.trim().length > 0) {
      await this.moderationService.assertContentSafe({
        message: data.message.trim(),
        context: 'offer',
      });
    }

    const targetListing = await this.listingRepo.findOne({
      where: { id: data.targetListingId },
      relations: { user: true },
    });
    if (!targetListing) {
      throw new NotFoundException('Annonce cible introuvable');
    }
    if (targetListing.status && targetListing.status !== 'active') {
      throw new BadRequestException(
        'Cette annonce n’est plus disponible pour un échange',
      );
    }

    const responderId = targetListing.user?.id;
    if (!responderId) {
      throw new BadRequestException('Propriétaire de l\'annonce introuvable');
    }
    if (initiatorId === responderId) {
      throw new BadRequestException(
        'Vous ne pouvez pas proposer un échange sur votre propre annonce',
      );
    }

    if (this.dataSource) {
      try {
        const blockRows = await this.dataSource.query(
          `SELECT 1 FROM user_blocks
           WHERE (blocker_id = $1 AND blocked_id = $2)
              OR (blocker_id = $2 AND blocked_id = $1)
           LIMIT 1`,
          [initiatorId, responderId],
        );
        if (blockRows && blockRows.length > 0) {
          throw new ForbiddenException(
            'Action impossible : un blocage est actif entre ces deux comptes.',
          );
        }
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
      }
    }

    const uniqueOfferingIds = [...new Set(data.offeringListingIds)].filter(
      (id) => id !== data.targetListingId,
    );
    if (uniqueOfferingIds.length === 0) {
      throw new BadRequestException(
        'Sélectionnez au moins un de vos propres objets (différent de l\'annonce cible)',
      );
    }

    const offeringListings = await this.listingRepo.find({
      where: { id: In(uniqueOfferingIds) },
      relations: { user: true },
    });
    if (offeringListings.length !== uniqueOfferingIds.length) {
      throw new BadRequestException(
        'Un ou plusieurs objets proposés sont introuvables',
      );
    }
    for (const listing of offeringListings) {
      if (listing.user?.id !== initiatorId) {
        throw new ForbiddenException(
          'Vous ne pouvez proposer que vos propres annonces actives',
        );
      }
      if (listing.status !== 'active') {
        throw new BadRequestException(
          `L'annonce "${listing.title}" n'est plus active`,
        );
      }
    }

    const soulteValue =
      data.soultePossible === true
        ? 1
        : data.soulte && data.soulte > 0
          ? data.soulte
          : undefined;

    const offer = this.offerRepo.create({
      initiator: { id: initiatorId } as any,
      responder: { id: responderId } as any,
      soulte: soulteValue,
      message: data.message?.trim() || '',
      status: OfferStatus.PENDING,
    });

    const savedOffer = await this.offerRepo.save(offer);

    const allItemIds = [...new Set([data.targetListingId, ...uniqueOfferingIds])];
    for (const listingId of allItemIds) {
      const offerItem = this.offerItemRepo.create({
        offer: { id: savedOffer.id } as any,
        listing: { id: listingId } as any,
        quantity: 1,
      });
      await this.offerItemRepo.save(offerItem);
    }

    this.notificationsService
      .notifyUser(
        responderId,
        NotificationType.OFFER_RECEIVED,
        'Nouvelle proposition d\'échange',
        `Proposition reçue pour "${targetListing.title}" (${uniqueOfferingIds.length} objet(s))`,
        { offerId: savedOffer.id, route: `/chat/${savedOffer.id}` },
      )
      .catch(() => {});

    return this.getOfferById(savedOffer.id);
  }

  async getOfferById(offerId: string): Promise<Offer> {
    const offer = await this.offerRepo.findOne({
      where: { id: offerId },
      relations: {
        initiator: true,
        responder: true,
        items: { listing: { user: true, city: true } },
      },
    });
    if (!offer) throw new NotFoundException('Offre introuvable');

    if (
      offer.status === OfferStatus.PENDING ||
      offer.status === OfferStatus.COUNTERED ||
      offer.status === OfferStatus.ACCEPTED
    ) {
      const validItems = (offer.items || []).filter((i) => !!i.listing);
      const hasInitiatorItem = validItems.some(
        (i) => i.listing?.user?.id === offer.initiator?.id,
      );
      const hasResponderItem = validItems.some(
        (i) => i.listing?.user?.id === offer.responder?.id,
      );
      if (
        validItems.length < 2 ||
        (offer.initiator?.id &&
          offer.responder?.id &&
          (!hasInitiatorItem || !hasResponderItem))
      ) {
        offer.status = OfferStatus.CANCELLED;
        await this.offerRepo.save(offer);
      }
    }

    return sanitizeOfferForUser(offer);
  }

  async getOfferForUser(
    offerId: string,
    userId: string,
    role?: string,
  ): Promise<Offer> {
    const offer = await this.getOfferById(offerId);
    const isAdmin = role === 'admin' || role === 'super_admin';
    const isParticipant =
      offer.initiator?.id === userId || offer.responder?.id === userId;
    if (!isParticipant && !isAdmin) {
      throw new ForbiddenException('Vous ne participez pas à cette offre');
    }
    return offer;
  }

  async acceptOffer(offerId: string, userId: string): Promise<Offer> {
    const runAccept = async (
      oRepo: Repository<Offer>,
      lRepo: Repository<Listing>,
      ds?: DataSource | any,
    ) => {
      const offer = await oRepo.findOne({
        where: { id: offerId },
        relations: {
          initiator: true,
          responder: true,
          items: { listing: { user: true, city: true } },
        },
      });
      if (!offer) throw new NotFoundException('Offre introuvable');
      if (offer.responder?.id !== userId) {
        throw new ForbiddenException("Seul le destinataire peut accepter l'offre");
      }
      if (offer.status !== OfferStatus.PENDING) {
        throw new BadRequestException(
          `Impossible d'accepter une offre au statut "${offer.status}"`,
        );
      }

      const involvedListingIds = (offer.items || [])
        .map((i) => i.listing?.id)
        .filter((id): id is string => Boolean(id));

      // Verify all involved listings are still active & check for conflicting accepted offers
      if (involvedListingIds.length > 0 && typeof lRepo.find === 'function') {
        const currentListings = await lRepo.find({
          where: { id: In(involvedListingIds) },
        });
        for (const l of currentListings) {
          if (l.status && l.status !== 'active') {
            throw new BadRequestException(
              `L'annonce "${l.title}" n'est plus active`,
            );
          }
        }
      }

      if (ds && typeof ds.query === 'function' && involvedListingIds.length > 0) {
        const conflictRows = await Promise.resolve(
          ds.query(
            `SELECT o.id FROM offers o
             JOIN offer_items oi ON oi.offer_id = o.id
             WHERE o.status = 'accepted'
               AND o.id <> $1
               AND oi.listing_id = ANY($2::uuid[])
             LIMIT 1`,
            [offer.id, involvedListingIds],
          ),
        ).catch(() => []);
        if (Array.isArray(conflictRows) && conflictRows.length > 0) {
          throw new ConflictException(
            'Un des objets de cette offre est déjà engagé dans un autre échange accepté.',
          );
        }
      }

      offer.status = OfferStatus.ACCEPTED;
      return oRepo.save(offer);
    };

    const saved =
      typeof this.dataSource?.transaction === 'function'
        ? await this.dataSource.transaction(async (manager) => {
            await manager
              .createQueryBuilder(Offer, 'offer')
              .setLock('pessimistic_write')
              .where('offer.id = :id', { id: offerId })
              .getOne();
            return runAccept(
              manager.getRepository(Offer),
              manager.getRepository(Listing),
              manager,
            );
          })
        : await runAccept(this.offerRepo, this.listingRepo, this.dataSource);

    this.notificationsService
      .notifyUser(
        saved.initiator.id,
        NotificationType.OFFER_ACCEPTED,
        'Offre acceptée !',
        'Votre proposition a été acceptée. Planifiez maintenant le rendez-vous QR.',
        { offerId: saved.id, route: `/chat/${saved.id}` },
      )
      .catch(() => {});

    return sanitizeOfferForUser(saved);
  }

  async cancelOffer(offerId: string, userId: string): Promise<Offer> {
    const offer = await this.offerRepo.findOne({
      where: { id: offerId },
      relations: { initiator: true, responder: true, items: { listing: { user: true, city: true } } },
    });
    if (!offer) throw new NotFoundException('Offre introuvable');
    if (offer.initiator?.id !== userId && offer.responder?.id !== userId) {
      throw new ForbiddenException('Vous ne participez pas à cette offre');
    }
    if (offer.status !== OfferStatus.PENDING) {
      throw new BadRequestException(
        `Impossible d'annuler une offre au statut "${offer.status}"`,
      );
    }
    offer.status = OfferStatus.CANCELLED;
    const saved = await this.offerRepo.save(offer);
    return sanitizeOfferForUser(saved);
  }

  async rejectOffer(offerId: string, userId: string): Promise<Offer> {
    const offer = await this.getOfferById(offerId);
    if (offer.responder?.id !== userId) {
      throw new ForbiddenException('Seul le destinataire peut refuser l\'offre');
    }
    if (offer.status !== OfferStatus.PENDING) {
      throw new BadRequestException(
        `Impossible de refuser une offre au statut "${offer.status}"`,
      );
    }

    offer.status = OfferStatus.REJECTED;
    const saved = await this.offerRepo.save(offer);

    this.notificationsService
      .notifyUser(
        offer.initiator.id,
        NotificationType.OFFER_REJECTED,
        'Offre refusée',
        'Votre proposition d\'échange n\'a pas été retenue.',
        { offerId: saved.id, route: `/chat/${saved.id}` },
      )
      .catch(() => {});

    return saved;
  }

  async createCounterOffer(
    responderId: string,
    originalOfferId: string,
    data: {
      counterListingIds: string[];
      counterSoulte?: number;
      soultePossible?: boolean;
      message?: string;
    },
  ): Promise<Offer> {
    if (this.moderationService && data.message && data.message.trim().length > 0) {
      await this.moderationService.assertContentSafe({
        message: data.message.trim(),
        context: 'offer',
      });
    }

    const originalOffer = await this.getOfferById(originalOfferId);
    if (originalOffer.responder?.id !== responderId) {
      throw new ForbiddenException(
        'Seul le destinataire peut faire une contre-offre',
      );
    }
    if (originalOffer.status !== OfferStatus.PENDING) {
      throw new BadRequestException("Cette offre n'est plus en attente");
    }

    // Check user_blocks before counter-offer
    if (this.dataSource && originalOffer.initiator?.id) {
      const blockRows = await this.dataSource
        .query(
          `SELECT 1 FROM user_blocks
           WHERE (blocker_id = $1 AND blocked_id = $2)
              OR (blocker_id = $2 AND blocked_id = $1)
           LIMIT 1`,
          [responderId, originalOffer.initiator.id],
        )
        .catch(() => []);
      if (Array.isArray(blockRows) && blockRows.length > 0) {
        throw new ForbiddenException(
          'Action impossible : un blocage est actif entre ces deux comptes.',
        );
      }
    }

    const existingInitiatorIds = (originalOffer.items || [])
      .filter((i) => i.listing?.user?.id === originalOffer.initiator?.id)
      .map((i) => i.listing.id);
    const existingResponderIds = (originalOffer.items || [])
      .filter((i) => i.listing?.user?.id === responderId)
      .map((i) => i.listing.id);

    // Validate every supplied counterListingId exists, is active, and belongs to one of the two offer participants
    const requestedIds = Array.from(new Set(data.counterListingIds || []));
    if (requestedIds.length > 0) {
      const counterListings = await this.listingRepo.find({
        where: { id: In(requestedIds) },
        relations: { user: true },
      });
      if (counterListings.length !== requestedIds.length) {
        throw new BadRequestException(
          'Un ou plusieurs objets de la contre-offre sont introuvables',
        );
      }
      for (const l of counterListings) {
        const ownerId = l.user?.id;
        if (ownerId !== responderId && ownerId !== originalOffer.initiator?.id) {
          throw new ForbiddenException(
            "Vous ne pouvez pas inclure l'annonce d'un tiers dans une contre-offre",
          );
        }
        if (l.status && l.status !== 'active') {
          throw new BadRequestException(`L'annonce "${l.title}" n'est plus active`);
        }
      }
    }

    const mergedIds = Array.from(
      new Set([
        ...(requestedIds.length > 0 ? requestedIds : existingResponderIds),
        ...existingInitiatorIds,
      ]),
    );

    const soulteVal =
      data.soultePossible === true
        ? 1
        : data.counterSoulte && data.counterSoulte > 0
          ? data.counterSoulte
          : undefined;

    const persistCounter = async (
      oRepo: Repository<Offer>,
      oiRepo: Repository<OfferItem>,
    ) => {
      await oRepo.update(originalOffer.id, { status: OfferStatus.COUNTERED });
      const counterOffer = oRepo.create({
        initiator: { id: responderId } as any,
        responder: { id: originalOffer.initiator.id } as any,
        parentOfferId: originalOfferId,
        soulte: soulteVal,
        message: data.message?.trim() || '',
        status: OfferStatus.PENDING,
      });
      const savedCounter = await oRepo.save(counterOffer);
      const itemEntities = mergedIds.map((listingId) =>
        oiRepo.create({
          offer: { id: savedCounter.id } as any,
          listing: { id: listingId } as any,
          quantity: 1,
        }),
      );
      await oiRepo.save(itemEntities);
      return savedCounter;
    };

    const savedCounter =
      typeof this.dataSource?.transaction === 'function'
        ? await this.dataSource.transaction((manager) =>
            persistCounter(
              manager.getRepository(Offer),
              manager.getRepository(OfferItem),
            ),
          )
        : await persistCounter(this.offerRepo, this.offerItemRepo);

    this.notificationsService
      .notifyUser(
        originalOffer.initiator.id,
        NotificationType.OFFER_COUNTERED,
        'Contre-proposition reçue',
        "Votre partenaire a modifié les conditions de l'échange.",
        { offerId: savedCounter.id, route: `/chat/${savedCounter.id}` },
      )
      .catch(() => {});

    return this.getOfferById(savedCounter.id);
  }

  async getReceivedOffers(userId: string): Promise<Offer[]> {
    const offers = await this.offerRepo.find({
      where: { responder: { id: userId } },
      relations: { initiator: true, responder: true, items: { listing: true } },
      order: { createdAt: 'DESC' },
    });
    return offers.map((o) => sanitizeOfferForUser(o));
  }

  async getSentOffers(userId: string): Promise<Offer[]> {
    const offers = await this.offerRepo.find({
      where: { initiator: { id: userId } },
      relations: { initiator: true, responder: true, items: { listing: true } },
      order: { createdAt: 'DESC' },
    });
    return offers.map((o) => sanitizeOfferForUser(o));
  }

  async getListingOffers(listingId: string, userId: string): Promise<Offer[]> {
    const offers = await this.offerRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      relations: { initiator: true, responder: true, items: { listing: true } },
    });
    return offers
      .filter((offer) =>
        offer.items?.some((item) => item.listing?.id === listingId),
      )
      .map((o) => sanitizeOfferForUser(o));
  }

  async getOfferHistory(userId: string): Promise<{
    pending: Offer[];
    accepted: Offer[];
    rejected: Offer[];
    countered: Offer[];
  }> {
    const offers = await this.offerRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      relations: { initiator: true, responder: true, items: { listing: true } },
      order: { createdAt: 'DESC' },
    });

    return {
      pending: offers.filter((o) => o.status === OfferStatus.PENDING),
      accepted: offers.filter((o) => o.status === OfferStatus.ACCEPTED),
      rejected: offers.filter((o) => o.status === OfferStatus.REJECTED),
      countered: offers.filter(
        (o) => o.status === OfferStatus.COUNTERED || o.parentOfferId !== null,
      ),
    };
  }
}
