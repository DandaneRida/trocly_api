import {
  Injectable,
  OnModuleInit,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  Inject,
  Optional,
  forwardRef,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, In, LessThan, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { Meeting, MeetingStatus } from './meeting.entity';
import { Offer } from '../offers/offer.entity';
import { Listing } from '../listings/listing.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification.entity';
import { ChatGateway } from '../messages/chat.gateway';
import {
  getQrSecret,
  safeEqual,
  sanitizeMeetingForUser,
} from '../common/security.util';

/**
 * Coordinates physical Safe Zone handover meetings and the HMAC-SHA256 double-scan QR handshake.
 *
 * Security & Concurrency Invariants:
 * - Each participant receives only their own signed QR payload (`myQrPayload`); partner payloads
 *   are masked server-side to prevent remote self-validation.
 * - `scanQRCode` validates signatures in constant time (`safeEqual`) inside a `pessimistic_write`
 *   transaction, transitioning listings to `EXCHANGED` and cancelling competing offers/meetings.
 * - A scheduled cron job expires overdue meetings after their 2-hour grace window.
 */
@Injectable()
export class MeetingsService implements OnModuleInit {
  private readonly logger = new Logger(MeetingsService.name);
  private readonly QR_SECRET = getQrSecret();

  constructor(
    @InjectRepository(Meeting) private meetingRepo: Repository<Meeting>,
    @InjectRepository(Offer) private offerRepo: Repository<Offer>,
    @InjectRepository(Listing) private listingRepo: Repository<Listing>,
    private dataSource: DataSource,
    private notificationsService: NotificationsService,
    @Optional()
    @Inject(forwardRef(() => ChatGateway))
    private chatGateway?: ChatGateway,
  ) {}

  async onModuleInit() {
    await this.dataSource.query(`
      ALTER TABLE meetings
        ADD COLUMN IF NOT EXISTS initiator_id uuid,
        ADD COLUMN IF NOT EXISTS responder_id uuid,
        ADD COLUMN IF NOT EXISTS proposed_location text,
        ADD COLUMN IF NOT EXISTS expires_at timestamptz,
        ADD COLUMN IF NOT EXISTS qr_payload_initiator text,
        ADD COLUMN IF NOT EXISTS qr_payload_responder text,
        ADD COLUMN IF NOT EXISTS initiator_scanned_at timestamptz,
        ADD COLUMN IF NOT EXISTS responder_scanned_at timestamptz,
        ADD COLUMN IF NOT EXISTS scanned_at timestamptz,
        ADD COLUMN IF NOT EXISTS scanned_by_id uuid,
        ADD COLUMN IF NOT EXISTS cancel_reason text,
        ADD COLUMN IF NOT EXISTS cancelled_by_id uuid;
      DO $$ BEGIN
        ALTER TYPE meetings_status_enum ADD VALUE IF NOT EXISTS 'cancelled';
      EXCEPTION WHEN undefined_object THEN NULL; END $$;
      DO $$ BEGIN
        ALTER TABLE meetings ALTER COLUMN offer_id TYPE uuid USING offer_id::uuid;
      EXCEPTION WHEN others THEN NULL; END $$;
      UPDATE meetings m
      SET status = 'cancelled',
          cancel_reason = COALESCE(m.cancel_reason, 'Annonce supprimée'),
          qr_payload_initiator = NULL,
          qr_payload_responder = NULL
      WHERE m.status IN ('proposed', 'accepted')
        AND (
          (
            SELECT COUNT(*)
            FROM offer_items oi
            JOIN listings l ON l.id = oi.listing_id
            WHERE oi.offer_id::text = m.offer_id::text
          ) < 2
          OR EXISTS (
            SELECT 1 FROM offers o
            WHERE o.id::text = m.offer_id::text AND o.status IN ('cancelled', 'rejected')
          )
        );
      DO $$ BEGIN
        ALTER TABLE meetings ALTER COLUMN negotiation_id DROP NOT NULL;
      EXCEPTION WHEN undefined_column THEN NULL; END $$;
      DO $$ BEGIN
        ALTER TABLE meetings ALTER COLUMN proposed_by DROP NOT NULL;
      EXCEPTION WHEN undefined_column THEN NULL; END $$;
      DO $$ BEGIN
        ALTER TABLE meetings ALTER COLUMN place DROP NOT NULL;
      EXCEPTION WHEN undefined_column THEN NULL; END $$;
      -- Deduplicate any legacy concurrent active meetings per offer (keep newest)
      UPDATE meetings m
      SET status = 'cancelled',
          cancel_reason = COALESCE(m.cancel_reason, 'Remplacé par un rendez-vous plus récent'),
          qr_payload_initiator = NULL,
          qr_payload_responder = NULL
      WHERE m.status IN ('proposed', 'accepted')
        AND m.id NOT IN (
          SELECT DISTINCT ON (offer_id) id
          FROM meetings
          WHERE status IN ('proposed', 'accepted')
          ORDER BY offer_id, created_at DESC
        );
      -- Enforce technically: max 1 active meeting (proposed or accepted) per offer/chat
      CREATE UNIQUE INDEX IF NOT EXISTS idx_meetings_one_active_per_offer
        ON meetings (offer_id)
        WHERE status IN ('proposed', 'accepted');
    `);
  }

  generateQRPayload(meetingId: string, userId: string, expiresAt: Date): string {
    const payload = `${meetingId}:${userId}:${expiresAt.getTime()}`;
    const signature = crypto
      .createHmac('sha256', this.QR_SECRET)
      .update(payload)
      .digest('hex');
    return `${payload}:${signature}`;
  }

  verifyQRPayload(
    payload: string,
  ): { meetingId: string; userId: string; expiresAt: Date } | null {
    try {
      const parts = payload.split(':');
      if (parts.length !== 4) return null;

      const [meetingId, userId, expiresAtStr, signature] = parts;
      const expectedSignature = crypto
        .createHmac('sha256', this.QR_SECRET)
        .update(`${meetingId}:${userId}:${expiresAtStr}`)
        .digest('hex');

      if (!safeEqual(signature, expectedSignature)) return null;

      const expiresAt = new Date(parseInt(expiresAtStr, 10));
      if (Number.isNaN(expiresAt.getTime()) || expiresAt < new Date()) {
        return null;
      }

      return { meetingId, userId, expiresAt };
    } catch {
      return null;
    }
  }

  /**
   * D1 - Propose a meeting (place + time slot) linked to an offer
   */
  async createMeeting(
    offerId: string,
    proposerId: string,
    proposedLocation: string,
    scheduledAt: Date,
    _explicitResponderId?: string,
  ): Promise<Meeting> {
    if (!proposedLocation || !proposedLocation.trim()) {
      throw new BadRequestException('Le lieu de rendez-vous est obligatoire');
    }
    if (Number.isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('Date ou créneau invalide');
    }
    const nowMs = Date.now();
    if (scheduledAt.getTime() < nowMs - 5 * 60 * 1000) {
      throw new BadRequestException(
        'Le créneau de rendez-vous ne peut pas être dans le passé',
      );
    }
    if (scheduledAt.getTime() > nowMs + 90 * 24 * 60 * 60 * 1000) {
      throw new BadRequestException(
        'Le créneau de rendez-vous ne peut pas dépasser 90 jours',
      );
    }

    const offer = await this.offerRepo.findOne({
      where: { id: offerId },
      relations: {
        initiator: true,
        responder: true,
        items: { listing: { user: true } },
      },
    });

    if (!offer) {
      throw new NotFoundException('Offre introuvable pour ce rendez-vous');
    }

    const isParticipant =
      offer.initiator?.id === proposerId || offer.responder?.id === proposerId;
    if (!isParticipant) {
      throw new ForbiddenException('Vous ne participez pas à cette offre');
    }
    const validItems = (offer.items || []).filter((i) => !!i.listing);
    const hasInitiatorItem = validItems.some(
      (i) => i.listing?.user?.id === offer.initiator?.id,
    );
    const hasResponderItem = validItems.some(
      (i) => i.listing?.user?.id === offer.responder?.id,
    );
    if (validItems.length < 2 || !hasInitiatorItem || !hasResponderItem) {
      offer.status = 'cancelled' as any;
      await this.offerRepo.save(offer);
      throw new BadRequestException(
        'Impossible de planifier un rendez-vous : une annonce de cet échange a été supprimée',
      );
    }
    if (offer.status !== 'accepted') {
      throw new BadRequestException(
        "L'offre doit être acceptée avant de proposer un rendez-vous",
      );
    }
    const responderId =
      offer.initiator?.id === proposerId
        ? offer.responder?.id
        : offer.initiator?.id;

    if (!responderId) {
      throw new BadRequestException(
        'Impossible de déterminer le partenaire pour ce rendez-vous',
      );
    }

    // Check user_blocks before scheduling meeting
    if (this.dataSource && typeof this.dataSource.query === 'function') {
      const blocked = await this.dataSource
        .query(
          `SELECT 1 FROM user_blocks
           WHERE (blocker_id = $1 AND blocked_id = $2)
              OR (blocker_id = $2 AND blocked_id = $1)
           LIMIT 1`,
          [proposerId, responderId],
        )
        .catch(() => []);
      if (Array.isArray(blocked) && blocked.length > 0) {
        throw new ForbiddenException(
          'Impossible de planifier un rendez-vous : un blocage est actif entre ces comptes.',
        );
      }
    }

    // Enforce business rule: strictly 1 active meeting (proposed or accepted) per offer/chat
    const existingActive = await this.meetingRepo.findOne({
      where: {
        offerId,
        status: In([MeetingStatus.PROPOSED, MeetingStatus.ACCEPTED]),
      },
      relations: { initiator: true, responder: true },
    });
    if (existingActive) {
      if (existingActive.expiresAt && new Date() > existingActive.expiresAt) {
        existingActive.status = MeetingStatus.EXPIRED;
        await this.meetingRepo.save(existingActive);
      } else {
        throw new ConflictException(
          'Un rendez-vous actif existe déjà pour cet échange. Annulez-le ou acceptez-le avant d\'en proposer un autre.',
        );
      }
    }

    const expiresAt = new Date(scheduledAt.getTime() + 2 * 60 * 60 * 1000);

    const meeting = this.meetingRepo.create({
      offerId,
      initiator: { id: proposerId } as any,
      responder: { id: responderId } as any,
      proposedLocation: proposedLocation.trim(),
      scheduledAt,
      expiresAt,
      status: MeetingStatus.PROPOSED,
    });

    const saved = await this.meetingRepo.save(meeting);

    this.notificationsService
      .notifyUser(
        responderId,
        NotificationType.MEETING_PROPOSED,
        'Nouvelle proposition de rendez-vous',
        `Lieu : ${proposedLocation.trim()}`,
        { meetingId: saved.id, offerId, route: `/my-qr/${saved.id}` },
      )
      .catch(() => {});

    const hydrated = (await this.getMeeting(saved.id)) || saved;
    this.chatGateway?.emitMeetingUpdated({
      action: 'proposed',
      offerId,
      actorId: proposerId,
      meeting: hydrated,
      participantIds: [proposerId, responderId],
    });
    return sanitizeMeetingForUser(hydrated, proposerId);
  }

  /**
   * List meetings for authenticated user (sanitized with viewer's own QR only)
   */
  async getMyMeetings(userId: string): Promise<Meeting[]> {
    const meetings = await this.meetingRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      relations: { initiator: true, responder: true },
      order: { scheduledAt: 'DESC' },
    });
    return meetings.map((m) => sanitizeMeetingForUser(m, userId));
  }

  /**
   * List meetings for a specific offer (participant-only, sanitized with viewer's own QR only)
   */
  async getMeetingsByOffer(offerId: string, userId: string): Promise<Meeting[]> {
    const meetings = await this.meetingRepo.find({
      where: { offerId },
      relations: { initiator: true, responder: true },
      order: { createdAt: 'DESC' },
    });
    return meetings
      .filter((m) => m.initiator?.id === userId || m.responder?.id === userId)
      .map((m) => sanitizeMeetingForUser(m, userId));
  }

  /**
   * D2 - Accept a proposed meeting and generate signed QR payloads for both participants
   */
  async acceptMeeting(meetingId: string, userId: string): Promise<Meeting> {
    const meeting = await this.meetingRepo.findOne({
      where: { id: meetingId },
      relations: { initiator: true, responder: true },
    });
    if (!meeting) throw new NotFoundException('Rendez-vous introuvable');
    if (
      meeting.initiator?.id !== userId &&
      meeting.responder?.id !== userId
    ) {
      throw new ForbiddenException('Accès refusé à ce rendez-vous');
    }
    if (meeting.initiator?.id === userId) {
      throw new ForbiddenException(
        'Seul le destinataire de la proposition de rendez-vous peut l\'accepter et générer les QR codes',
      );
    }
    if (meeting.expiresAt && new Date() > meeting.expiresAt) {
      meeting.status = MeetingStatus.EXPIRED;
      await this.meetingRepo.save(meeting);
      throw new BadRequestException('Ce rendez-vous a expiré');
    }
    if (meeting.status !== MeetingStatus.PROPOSED) {
      throw new BadRequestException(
        `Impossible d'accepter un rendez-vous au statut "${meeting.status}"`,
      );
    }

    meeting.status = MeetingStatus.ACCEPTED;
    meeting.qrPayloadInitiator = this.generateQRPayload(
      meeting.id,
      meeting.initiator.id,
      meeting.expiresAt,
    );
    meeting.qrPayloadResponder = this.generateQRPayload(
      meeting.id,
      meeting.responder.id,
      meeting.expiresAt,
    );

    const saved = await this.meetingRepo.save(meeting);

    const otherId =
      meeting.initiator.id === userId
        ? meeting.responder.id
        : meeting.initiator.id;
    this.notificationsService
      .notifyUser(
        otherId,
        NotificationType.MEETING_ACCEPTED,
        'Rendez-vous confirmé — QR prêts',
        `Vos QR codes pour "${meeting.proposedLocation}" sont disponibles.`,
        { meetingId: saved.id, route: `/my-qr/${saved.id}` },
      )
      .catch(() => {});

    this.chatGateway?.emitMeetingUpdated({
      action: 'accepted',
      offerId: saved.offerId,
      actorId: userId,
      meeting: saved,
      participantIds: [meeting.initiator?.id, meeting.responder?.id],
    });

    return sanitizeMeetingForUser(saved, userId);
  }

  /**
   * Cancel a proposed or accepted meeting (by either participant) and notify partner
   */
  async cancelMeeting(
    meetingId: string,
    userId: string,
    reason?: string,
  ): Promise<Meeting> {
    const meeting = await this.meetingRepo.findOne({
      where: { id: meetingId },
      relations: { initiator: true, responder: true },
    });
    if (!meeting) throw new NotFoundException('Rendez-vous introuvable');

    const isInitiator = meeting.initiator?.id === userId;
    const isResponder = meeting.responder?.id === userId;
    if (!isInitiator && !isResponder) {
      throw new ForbiddenException('Accès refusé à ce rendez-vous');
    }

    if (
      meeting.status === MeetingStatus.VALIDATED ||
      meeting.status === MeetingStatus.COMPLETED
    ) {
      throw new BadRequestException(
        'Impossible d\'annuler un rendez-vous déjà validé',
      );
    }
    if (meeting.status === MeetingStatus.CANCELLED) {
      return meeting;
    }

    const cleanReason = reason?.trim() || 'Annulé par votre partenaire';
    meeting.status = MeetingStatus.CANCELLED;
    meeting.cancelReason = cleanReason;
    meeting.cancelledById = userId;
    meeting.qrPayloadInitiator = null as any;
    meeting.qrPayloadResponder = null as any;

    const saved = await this.meetingRepo.save(meeting);

    const otherId = isInitiator ? meeting.responder?.id : meeting.initiator?.id;
    const cancellerName = isInitiator
      ? meeting.initiator?.displayName || 'Votre partenaire'
      : meeting.responder?.displayName || 'Votre partenaire';

    if (otherId) {
      this.notificationsService
        .notifyUser(
          otherId,
          NotificationType.MEETING_CANCELLED,
          'Rendez-vous annulé',
          `${cancellerName} a annulé le rendez-vous prévu à « ${meeting.proposedLocation} » (${cleanReason}).`,
          {
            meetingId: saved.id,
            offerId: saved.offerId,
            route: `/my-qr/${saved.id}`,
          },
        )
        .catch(() => {});
    }

    this.chatGateway?.emitMeetingUpdated({
      action: 'cancelled',
      offerId: saved.offerId,
      actorId: userId,
      meeting: saved,
      participantIds: [meeting.initiator?.id, meeting.responder?.id],
    });

    return sanitizeMeetingForUser(saved, userId);
  }

  /**
   * D3 - Double-scan cross QR validation:
   * Both initiator and responder must scan each other's signed QR payload.
   * When both scans are recorded, meeting becomes VALIDATED and linked listings become EXCHANGED.
   */
  async scanQRCode(payload: string, scannedByUserId: string): Promise<Meeting> {
    const decoded = this.verifyQRPayload(payload);
    if (!decoded) {
      throw new BadRequestException('QR code invalide ou expiré');
    }

    const runScan = async (
      mRepo: Repository<Meeting>,
      oRepo: Repository<Offer>,
      lRepo: Repository<Listing>,
      ds?: any,
    ) => {
      const meeting = await mRepo.findOne({
        where: { id: decoded.meetingId },
        relations: { initiator: true, responder: true },
      });
      if (!meeting) {
        throw new NotFoundException('Rendez-vous introuvable');
      }

      const isInitiator = meeting.initiator?.id === scannedByUserId;
      const isResponder = meeting.responder?.id === scannedByUserId;
      if (!isInitiator && !isResponder) {
        throw new ForbiddenException('Vous ne participez pas à ce rendez-vous');
      }

      if (decoded.userId === scannedByUserId) {
        throw new BadRequestException(
          'Vous ne pouvez pas scanner votre propre QR code',
        );
      }

      const expectedPartnerId = isInitiator
        ? meeting.responder?.id
        : meeting.initiator?.id;
      if (decoded.userId !== expectedPartnerId) {
        throw new BadRequestException(
          'Ce QR code ne correspond pas à votre partenaire',
        );
      }

      if (meeting.expiresAt && new Date() > meeting.expiresAt) {
        meeting.status = MeetingStatus.EXPIRED;
        await mRepo.save(meeting);
        throw new BadRequestException('Ce rendez-vous a expiré (> 2h)');
      }

      if (meeting.status !== MeetingStatus.ACCEPTED) {
        throw new BadRequestException(
          'Le rendez-vous doit être accepté avant de scanner',
        );
      }

      const now = new Date();
      if (isInitiator) {
        meeting.initiatorScannedAt = now;
      } else {
        meeting.responderScannedAt = now;
      }

      let becameValidated = false;
      if (meeting.initiatorScannedAt && meeting.responderScannedAt) {
        becameValidated = true;
        meeting.status = MeetingStatus.VALIDATED;
        meeting.scannedAt = now;
        meeting.scannedById = scannedByUserId;

        const offer = await oRepo.findOne({
          where: { id: meeting.offerId },
          relations: { items: { listing: true } },
        });
        const exchangedListingIds = (offer?.items || [])
          .map((item) => item.listing?.id)
          .filter((id): id is string => Boolean(id));

        for (const lid of exchangedListingIds) {
          await lRepo.update(lid, { status: 'exchanged' as any });
        }

        // Cancel any conflicting open offers / meetings referencing the exchanged listings
        if (
          ds &&
          typeof ds.query === 'function' &&
          exchangedListingIds.length > 0
        ) {
          await Promise.resolve(
            ds.query(
              `UPDATE offers SET status = 'cancelled'
               WHERE id <> $1
                 AND status IN ('pending', 'accepted', 'countered')
                 AND id IN (
                   SELECT offer_id FROM offer_items WHERE listing_id = ANY($2::uuid[])
                 )`,
              [meeting.offerId, exchangedListingIds],
            ),
          ).catch(() => {});
          await Promise.resolve(
            ds.query(
              `UPDATE meetings
               SET status = 'cancelled',
                   cancel_reason = COALESCE(cancel_reason, 'Objet déjà échangé'),
                   qr_payload_initiator = NULL,
                   qr_payload_responder = NULL
               WHERE id <> $1
                 AND status IN ('proposed', 'accepted')
                 AND offer_id IN (
                   SELECT offer_id FROM offer_items WHERE listing_id = ANY($2::uuid[])
                 )`,
              [meeting.id, exchangedListingIds],
            ),
          ).catch(() => {});
        }
      }

      const saved = await mRepo.save(meeting);
      return { saved, becameValidated };
    };

    const { saved, becameValidated } =
      typeof this.dataSource?.transaction === 'function'
        ? await this.dataSource.transaction(async (manager) => {
            // Serialize concurrent double-scans on the same meeting row
            await manager
              .createQueryBuilder(Meeting, 'meeting')
              .setLock('pessimistic_write')
              .where('meeting.id = :id', { id: decoded.meetingId })
              .getOne();
            return runScan(
              manager.getRepository(Meeting),
              manager.getRepository(Offer),
              manager.getRepository(Listing),
              manager,
            );
          })
        : await runScan(
            this.meetingRepo,
            this.offerRepo,
            this.listingRepo,
            this.dataSource,
          );

    if (becameValidated) {
      for (const uid of [saved.initiator?.id, saved.responder?.id].filter(Boolean)) {
        this.notificationsService
          .notifyUser(
            uid!,
            NotificationType.MEETING_VALIDATED,
            'Échange validé par double scan !',
            'Laissez maintenant un avis à votre partenaire.',
            { meetingId: saved.id, route: `/review/${saved.id}` },
          )
          .catch(() => {});
      }
    }

    this.chatGateway?.emitMeetingUpdated({
      action: saved.status === MeetingStatus.VALIDATED ? 'completed' : 'scanned',
      offerId: saved.offerId,
      actorId: scannedByUserId,
      meeting: saved,
      participantIds: [saved.initiator?.id, saved.responder?.id],
    });
    return sanitizeMeetingForUser(saved, scannedByUserId);
  }

  async getMeeting(meetingId: string): Promise<Meeting | null> {
    const meeting = await this.meetingRepo.findOne({
      where: { id: meetingId },
      relations: { initiator: true, responder: true },
    });
    if (
      meeting &&
      (meeting.status === MeetingStatus.PROPOSED ||
        meeting.status === MeetingStatus.ACCEPTED) &&
      meeting.expiresAt &&
      new Date() > meeting.expiresAt
    ) {
      meeting.status = MeetingStatus.EXPIRED;
      await this.meetingRepo.save(meeting);
    }
    return meeting;
  }

  async getMeetingForUser(
    meetingId: string,
    userId: string,
    role?: string,
  ): Promise<(Meeting & { myQrPayload: string | null }) | null> {
    const meeting = await this.getMeeting(meetingId);
    if (!meeting) return null;
    const isAdmin = role === 'admin' || role === 'super_admin';
    const isParticipant =
      meeting.initiator?.id === userId || meeting.responder?.id === userId;
    if (!isParticipant && !isAdmin) {
      throw new ForbiddenException('Accès refusé à ce rendez-vous');
    }
    return sanitizeMeetingForUser(meeting, userId);
  }

  /**
   * Public certificate verification by reference (e.g. TRC-36CFD50D or full meeting UUID)
   */
  async verifyCertificateByRef(rawRef: string) {
    const cleaned = (rawRef || '')
      .toUpperCase()
      .replace(/^TRC/i, '')
      .replace(/[^A-F0-9]/g, '')
      .toLowerCase();

    if (cleaned.length < 6) {
      throw new BadRequestException('Référence de certificat invalide.');
    }

    let match: Meeting | null = null;
    if (typeof this.meetingRepo.createQueryBuilder === 'function') {
      match = await this.meetingRepo
        .createQueryBuilder('m')
        .leftJoinAndSelect('m.initiator', 'initiator')
        .leftJoinAndSelect('m.responder', 'responder')
        .where('m.status IN (:...statuses)', {
          statuses: [MeetingStatus.VALIDATED, MeetingStatus.COMPLETED],
        })
        .andWhere(`REPLACE(LOWER(m.id::text), '-', '') LIKE :prefix`, {
          prefix: `${cleaned}%`,
        })
        .orderBy('m.updatedAt', 'DESC')
        .getOne();
    } else {
      const candidates = await this.meetingRepo.find({
        where: {
          status: In([MeetingStatus.VALIDATED, MeetingStatus.COMPLETED]),
        },
        relations: { initiator: true, responder: true },
        order: { updatedAt: 'DESC' },
      });
      match =
        candidates.find((m) =>
          (m.id || '').replace(/-/g, '').toLowerCase().startsWith(cleaned),
        ) || null;
    }

    if (!match) {
      return {
        verified: false,
        reference: rawRef.trim().toUpperCase(),
        message: "Aucun certificat d'échange validé ne correspond à cette référence.",
      };
    }

    const hex = match.id.replace(/-/g, '').toUpperCase();
    const shortRef = `TRC-${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
    const initInitial = (match.initiator?.displayName || 'M')[0].toUpperCase();
    const respInitial = (match.responder?.displayName || 'M')[0].toUpperCase();
    const masked = `${initInitial}. ⇄ ${respInitial}.`;

    return {
      verified: true,
      reference: shortRef,
      status: match.status,
      location: match.proposedLocation,
      scheduledAt: match.scheduledAt,
      validatedAt: match.scannedAt || match.updatedAt,
      participantsMasked: masked,
      participants: masked,
    };
  }

  /**
   * D4 - Automatic expiration of overdue meetings (scheduledAt + 2h)
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async expireOverdueMeetings(): Promise<number> {
    const fetchOverdue = () =>
      this.meetingRepo.find({
        where: {
          status: In([MeetingStatus.PROPOSED, MeetingStatus.ACCEPTED]),
          expiresAt: LessThan(new Date()),
        },
        relations: { initiator: true, responder: true },
      });

    let overdue: Meeting[] = [];
    try {
      overdue = await fetchOverdue();
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (
        /Connection terminated|ECONNRESET|terminating connection|connection error/i.test(
          msg,
        )
      ) {
        await new Promise((r) => setTimeout(r, 500));
        try {
          overdue = await fetchOverdue();
        } catch (retryErr: any) {
          this.logger.warn(
            `Transient DB disconnect during expireOverdueMeetings retry: ${retryErr?.message || retryErr}`,
          );
          return 0;
        }
      } else {
        this.logger.warn(
          `expireOverdueMeetings skipped due to DB error: ${msg}`,
        );
        return 0;
      }
    }

    if (overdue.length === 0) return 0;

    for (const m of overdue) {
      try {
        m.status = MeetingStatus.EXPIRED;
        await this.meetingRepo.save(m);
      } catch (saveErr: any) {
        this.logger.warn(
          `Could not mark meeting ${m.id} expired: ${saveErr?.message || saveErr}`,
        );
        continue;
      }

      for (const uid of [m.initiator?.id, m.responder?.id].filter(Boolean)) {
        this.notificationsService
          .notifyUser(
            uid!,
            NotificationType.MEETING_EXPIRED,
            'Rendez-vous expiré',
            `Le créneau pour "${m.proposedLocation}" est dépassé de plus de 2 h.`,
            { meetingId: m.id, route: `/my-qr/${m.id}` },
          )
          .catch(() => {});
      }

      this.chatGateway?.emitMeetingUpdated({
        action: 'expired',
        offerId: m.offerId,
        meeting: m,
        participantIds: [m.initiator?.id, m.responder?.id],
      });
    }

    this.logger.log(`Expired ${overdue.length} overdue meeting(s)`);
    return overdue.length;
  }
}
