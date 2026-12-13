import {
  Injectable,
  OnModuleInit,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { DataSource, Repository } from 'typeorm';
import { User } from '../users/user.entity';
import { Listing, ListingStatus } from '../listings/listing.entity';
import { Offer, OfferStatus } from '../offers/offer.entity';
import { Meeting, MeetingStatus } from '../meetings/meeting.entity';
import { Review } from '../reviews/review.entity';
import { Report, ReportStatus } from '../reports/report.entity';
import { City } from '../cities/city.entity';
import { Wishlist } from '../wishlists/wishlist.entity';
import { CycleOffer } from '../cycles/cycle-offer.entity';
import { CyclesService } from '../cycles/cycles.service';
import { hashPassword, verifyPassword } from '../auth/auth.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ListingsService } from '../listings/listings.service';
import { TranslationService } from '../common/translation.service';
import { ContentModerationService } from '../common/content-moderation.service';
import { ExternalChatService } from '../messages/external-chat.service';

@Injectable()
export class AdminService implements OnModuleInit {
  constructor(
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Listing) private listingRepo: Repository<Listing>,
    @InjectRepository(Offer) private offerRepo: Repository<Offer>,
    @InjectRepository(Meeting) private meetingRepo: Repository<Meeting>,
    @InjectRepository(Review) private reviewRepo: Repository<Review>,
    @InjectRepository(Report) private reportRepo: Repository<Report>,
    @InjectRepository(City) private cityRepo: Repository<City>,
    @InjectRepository(Wishlist) private wishlistRepo: Repository<Wishlist>,
    @InjectRepository(CycleOffer) private cycleRepo: Repository<CycleOffer>,
    private dataSource: DataSource,
    private jwtService: JwtService,
    private notificationsService: NotificationsService,
    private listingsService: ListingsService,
    private translationService: TranslationService,
    private moderationService: ContentModerationService,
    private externalChatService: ExternalChatService,
    private cyclesService: CyclesService,
  ) {}

  async loginAdmin(email: string, password: string) {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPass = (password || '').trim();

    const expectedEmail = (process.env.ADMIN_EMAIL || 'admin@trocly.ma')
      .trim()
      .toLowerCase();
    const expectedPassword = (
      process.env.ADMIN_PASSWORD || 'TroclyAdmin2026!'
    ).trim();

    if (cleanEmail === expectedEmail && cleanPass === expectedPassword) {
      const accessToken = this.jwtService.sign(
        { sub: 'trocly-admin', role: 'admin', email: expectedEmail },
        { expiresIn: '24h' },
      );

      return {
        accessToken,
        admin: {
          email: expectedEmail,
          name: 'Administrateur Trocly',
          role: 'super_admin',
        },
      };
    }

    // Also allow any DB user promoted to role === 'admin'
    const dbAdmin = await this.userRepo.findOne({
      where: { email: cleanEmail },
    });
    if (
      dbAdmin &&
      dbAdmin.role === 'admin' &&
      dbAdmin.isActive !== false &&
      verifyPassword(cleanPass, dbAdmin.passwordHash)
    ) {
      const accessToken = this.jwtService.sign(
        { sub: dbAdmin.id, role: 'admin', email: dbAdmin.email },
        { expiresIn: '24h' },
      );
      return {
        accessToken,
        admin: {
          id: dbAdmin.id,
          email: dbAdmin.email,
          name: dbAdmin.displayName,
          role: 'admin',
        },
      };
    }

    throw new UnauthorizedException('Identifiants administrateur invalides');
  }

  async onModuleInit() {
    await this.dataSource
      .query(`ALTER TYPE report_status ADD VALUE IF NOT EXISTS 'pending'`)
      .catch(() => {});
    await this.dataSource
      .query(`ALTER TYPE report_status ADD VALUE IF NOT EXISTS 'reviewed'`)
      .catch(() => {});
    await this.dataSource
      .query(`ALTER TYPE report_status ADD VALUE IF NOT EXISTS 'resolved'`)
      .catch(() => {});
    await this.dataSource
      .query(`
        ALTER TABLE reports
          ADD COLUMN IF NOT EXISTS reported_listing_id uuid,
          ADD COLUMN IF NOT EXISTS reported_user_id uuid,
          ADD COLUMN IF NOT EXISTS description text,
          ADD COLUMN IF NOT EXISTS admin_notes text;
        CREATE TABLE IF NOT EXISTS admin_audit_logs (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          actor varchar(120) NOT NULL,
          action varchar(80) NOT NULL,
          target_type varchar(50),
          target_id varchar(120),
          details text,
          created_at timestamptz NOT NULL DEFAULT now()
        );
      `)
      .catch(() => {});
  }

  async recordAudit(
    actor: string | undefined,
    action: string,
    targetType: string,
    targetId: string,
    details?: string,
  ): Promise<void> {
    try {
      await this.dataSource.query(
        `INSERT INTO admin_audit_logs (actor, action, target_type, target_id, details)
         VALUES ($1, $2, $3, $4, $5)`,
        [actor || 'admin@trocly.ma', action, targetType, targetId, details || ''],
      );
    } catch {
      // Non-blocking audit persistence
    }
  }

  async getAuditLogs(limit = 100): Promise<any[]> {
    try {
      const rows = await this.dataSource.query(
        `SELECT id, actor, action, target_type AS "targetType", target_id AS "targetId", details, created_at AS "createdAt"
         FROM admin_audit_logs
         ORDER BY created_at DESC
         LIMIT $1`,
        [limit],
      );
      return rows || [];
    } catch {
      return [];
    }
  }

  async getDashboardStats() {
    const totalUsers = await this.userRepo.count();
    const verifiedUsers = await this.userRepo.count({
      where: { whatsappVerified: true },
    });
    const suspendedUsers = await this.userRepo.count({
      where: { isActive: false },
    });

    const totalListings = await this.listingRepo.count();
    const pendingReviewListings = await this.listingRepo.count({
      where: { status: ListingStatus.PENDING_REVIEW },
    });
    const activeListings = await this.listingRepo.count({
      where: { status: ListingStatus.ACTIVE },
    });
    const rejectedListings = await this.listingRepo.count({
      where: { status: ListingStatus.REJECTED },
    });
    const exchangedListings = await this.listingRepo.count({
      where: { status: ListingStatus.EXCHANGED },
    });

    const totalOffers = await this.offerRepo.count();
    const pendingOffers = await this.offerRepo.count({
      where: { status: OfferStatus.PENDING },
    });
    const acceptedOffers = await this.offerRepo.count({
      where: { status: OfferStatus.ACCEPTED },
    });
    const rejectedOffers = await this.offerRepo.count({
      where: { status: OfferStatus.REJECTED },
    });

    const totalMeetings = await this.meetingRepo.count();
    const proposedMeetings = await this.meetingRepo.count({
      where: { status: MeetingStatus.PROPOSED },
    });
    const acceptedMeetings = await this.meetingRepo.count({
      where: { status: MeetingStatus.ACCEPTED },
    });
    const validatedMeetings = await this.meetingRepo.count({
      where: { status: MeetingStatus.VALIDATED },
    });
    const cancelledMeetings = await this.meetingRepo.count({
      where: { status: MeetingStatus.CANCELLED },
    });

    const totalReviews = await this.reviewRepo.count();
    const reviews = await this.reviewRepo.find();
    const averageRating =
      totalReviews > 0
        ? Math.round(
            (reviews.reduce((sum, r) => sum + r.rating, 0) / totalReviews) * 10,
          ) / 10
        : 0;

    const totalReports = await this.reportRepo.count();
    const pendingReports = await this.reportRepo.count({
      where: { status: ReportStatus.PENDING },
    });
    const resolvedReports = await this.reportRepo.count({
      where: { status: ReportStatus.RESOLVED },
    });

    return {
      users: {
        total: totalUsers,
        verifiedWhatsapp: verifiedUsers,
        suspended: suspendedUsers,
        activeToday: totalUsers - suspendedUsers,
        newThisWeek: 0,
      },
      listings: {
        total: totalListings,
        pendingReview: pendingReviewListings,
        active: activeListings,
        rejected: rejectedListings,
        exchanged: exchangedListings,
      },
      offers: {
        total: totalOffers,
        pending: pendingOffers,
        accepted: acceptedOffers,
        rejected: rejectedOffers,
      },
      meetings: {
        total: totalMeetings,
        proposed: proposedMeetings,
        accepted: acceptedMeetings,
        validated: validatedMeetings,
        cancelled: cancelledMeetings,
      },
      reviews: {
        total: totalReviews,
        averageRating,
      },
      reports: {
        total: totalReports,
        pending: pendingReports,
        resolved: resolvedReports,
      },
    };
  }

  async getRecentExchanges(limit = 50): Promise<any[]> {
    return this.meetingRepo.find({
      relations: { initiator: true, responder: true },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  async getReports(status?: ReportStatus, limit = 50): Promise<Report[]> {
    const where: any = {};
    if (status) where.status = status;
    return this.reportRepo.find({
      where,
      relations: {
        reporter: true,
        reportedListing: { user: true, city: true },
      },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  async getPendingReports(limit = 20): Promise<Report[]> {
    return this.getReports(ReportStatus.PENDING, limit);
  }

  // ==================== FULL USER CRUD ====================

  async getAllUsers(search?: string, limit = 200): Promise<any[]> {
    const users = await this.userRepo.find({
      relations: { city: true, listings: true },
      order: { createdAt: 'DESC' },
      take: limit,
    });
    const reviews = await this.reviewRepo.find({
      relations: { reviewee: true },
    });
    const meetings = await this.meetingRepo.find({
      where: { status: MeetingStatus.VALIDATED },
      relations: { initiator: true, responder: true },
    });
    const allReports = await this.reportRepo.find({
      relations: { reportedListing: { user: true } },
    });

    const filtered = search
      ? users.filter((u) => {
          const q = search.toLowerCase();
          return (
            (u.displayName || '').toLowerCase().includes(q) ||
            (u.email || '').toLowerCase().includes(q) ||
            (u.whatsappNumber || '').toLowerCase().includes(q) ||
            (u.city?.name || '').toLowerCase().includes(q)
          );
        })
      : users;

    return filtered.map((u) => {
      const userReviews = reviews.filter((r) => r.reviewee?.id === u.id);
      const avgRating =
        userReviews.length > 0
          ? Math.round(
              (userReviews.reduce((s, r) => s + r.rating, 0) /
                userReviews.length) *
                10,
            ) / 10
          : null;
      const exchanges = meetings.filter(
        (m) => m.initiator?.id === u.id || m.responder?.id === u.id,
      ).length;
      const userReports = allReports.filter(
        (r) => r.reportedUserId === u.id || r.reportedListing?.user?.id === u.id,
      );
      const pendingReportsCount = userReports.filter(
        (r) => r.status !== ReportStatus.RESOLVED,
      ).length;
      return {
        id: u.id,
        displayName: u.displayName,
        email: u.email || '',
        whatsappNumber: u.whatsappNumber,
        whatsappVerified: Boolean(u.whatsappVerified),
        role: u.role || 'user',
        isActive: u.isActive !== false,
        city: u.city?.name || 'Meknès',
        cityId: u.city?.id || 1,
        listingsCount: u.listings?.length || 0,
        activeListingsCount:
          u.listings?.filter((l) => l.status === ListingStatus.ACTIVE).length ||
          0,
        exchangesCount: exchanges,
        reviewsCount: userReviews.length,
        averageRating: avgRating,
        reportsCount: userReports.length,
        pendingReportsCount,
        createdAt: u.createdAt,
      };
    });
  }

  private normalizePhone(raw: string): string {
    let digits = (raw || '').replace(/\D/g, '');
    if (digits.startsWith('00212')) digits = digits.slice(2);
    else if (digits.startsWith('0') && digits.length === 10)
      digits = '212' + digits.slice(1);
    else if (digits.length === 9 && /^[5-7]/.test(digits))
      digits = '212' + digits;
    if (!/^212\d{9}$/.test(digits)) {
      throw new BadRequestException(
        'Numéro marocain invalide (ex: 0612345678 ou +212612345678).',
      );
    }
    return `+${digits}`;
  }

  async createUser(data: {
    displayName: string;
    email?: string;
    password?: string;
    whatsappNumber: string;
    cityId?: number;
    role?: string;
    whatsappVerified?: boolean;
  }) {
    const displayName = (data.displayName || '').trim();
    if (!displayName) {
      throw new BadRequestException('Le nom complet est requis.');
    }

    const phone = this.normalizePhone(data.whatsappNumber);
    const email = (data.email || '').trim().toLowerCase() || null;

    if (email) {
      const dupEmail = await this.userRepo.findOne({ where: { email } });
      if (dupEmail) {
        throw new ConflictException('Cette adresse e-mail est déjà utilisée.');
      }
    }

    const dupPhone = await this.userRepo.findOne({
      where: { whatsappNumber: phone },
    });
    if (dupPhone) {
      throw new ConflictException('Ce numéro WhatsApp existe déjà.');
    }

    const city = await this.cityRepo.findOne({
      where: { id: Number(data.cityId || 1) },
    });

    const user = this.userRepo.create({
      displayName,
      email,
      passwordHash:
        data.password && data.password.trim().length >= 6
          ? hashPassword(data.password.trim())
          : null,
      whatsappNumber: phone,
      whatsappVerified: data.whatsappVerified !== false,
      role: data.role === 'admin' ? 'admin' : 'user',
      isActive: true,
      city: city || ({ id: 1 } as any),
    });

    const saved = await this.userRepo.save(user);
    return {
      id: saved.id,
      displayName: saved.displayName,
      email: saved.email || '',
      whatsappNumber: saved.whatsappNumber,
      whatsappVerified: saved.whatsappVerified,
      role: saved.role,
      isActive: saved.isActive,
      city: city?.name || 'Meknès',
    };
  }

  async updateUser(
    userId: string,
    data: {
      displayName?: string;
      email?: string;
      password?: string;
      whatsappNumber?: string;
      cityId?: number;
      role?: string;
      isActive?: boolean;
      whatsappVerified?: boolean;
    },
  ) {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: { city: true },
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable');

    if (data.displayName !== undefined && data.displayName.trim()) {
      user.displayName = data.displayName.trim();
    }
    if (data.email !== undefined) {
      const cleanEmail = data.email.trim().toLowerCase() || null;
      if (cleanEmail && cleanEmail !== user.email) {
        const dup = await this.userRepo.findOne({ where: { email: cleanEmail } });
        if (dup && dup.id !== user.id) {
          throw new ConflictException('Adresse e-mail déjà utilisée.');
        }
      }
      user.email = cleanEmail;
    }
    if (data.whatsappNumber !== undefined && data.whatsappNumber.trim()) {
      const phone = this.normalizePhone(data.whatsappNumber);
      if (phone !== user.whatsappNumber) {
        const dup = await this.userRepo.findOne({
          where: { whatsappNumber: phone },
        });
        if (dup && dup.id !== user.id) {
          throw new ConflictException('Numéro WhatsApp déjà utilisé.');
        }
      }
      user.whatsappNumber = phone;
    }
    if (data.password && data.password.trim().length >= 6) {
      user.passwordHash = hashPassword(data.password.trim());
    }
    if (data.cityId !== undefined) {
      const city = await this.cityRepo.findOne({ where: { id: Number(data.cityId) } });
      if (city) user.city = city;
    }
    if (data.role !== undefined) {
      user.role = data.role === 'admin' ? 'admin' : 'user';
    }
    if (data.isActive !== undefined) {
      user.isActive = Boolean(data.isActive);
    }
    if (data.whatsappVerified !== undefined) {
      user.whatsappVerified = Boolean(data.whatsappVerified);
    }

    const saved = await this.userRepo.save(user);
    return {
      id: saved.id,
      displayName: saved.displayName,
      email: saved.email || '',
      whatsappNumber: saved.whatsappNumber,
      whatsappVerified: saved.whatsappVerified,
      role: saved.role,
      isActive: saved.isActive,
      city: saved.city?.name || 'Meknès',
    };
  }

  async deleteUser(userId: string, actor?: string): Promise<{ message: string }> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('Utilisateur introuvable');

    await this.dataSource.transaction(async (manager) => {
      // Delete user's listings safely first
      const userListings: Array<{ id: string }> = await manager.query(
        `SELECT id FROM listings WHERE user_id = $1`,
        [userId],
      );
      const listingIds = userListings.map((l) => l.id);

      if (listingIds.length > 0) {
        await manager
          .query(`DELETE FROM favorites WHERE listing_id = ANY($1::uuid[])`, [listingIds])
          .catch(() => {});
        await manager
          .query(`DELETE FROM reports WHERE reported_listing_id = ANY($1::uuid[])`, [listingIds])
          .catch(() => {});
        await manager
          .query(`DELETE FROM offer_items WHERE listing_id = ANY($1::uuid[])`, [listingIds])
          .catch(() => {});
        await manager.query(`DELETE FROM listings WHERE id = ANY($1::uuid[])`, [listingIds]);
      }

      // Clean user-level dependencies
      await manager.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [userId]).catch(() => {});
      await manager.query(`DELETE FROM favorites WHERE user_id = $1`, [userId]).catch(() => {});
      await manager.query(`DELETE FROM device_tokens WHERE user_id = $1`, [userId]).catch(() => {});
      await manager.query(`DELETE FROM notifications WHERE user_id = $1`, [userId]).catch(() => {});
      await manager.query(`DELETE FROM messages WHERE sender_id = $1`, [userId]).catch(() => {});
      await manager
        .query(`DELETE FROM reviews WHERE reviewer_id = $1 OR reviewee_id = $1`, [userId])
        .catch(() => {});
      await manager
        .query(`DELETE FROM reports WHERE reporter_id = $1 OR reported_user_id = $1`, [userId])
        .catch(() => {});
      await manager
        .query(`DELETE FROM meetings WHERE initiator_id = $1 OR responder_id = $1`, [userId])
        .catch(() => {});
      const userOffers: Array<{ id: string }> = await manager
        .query(`SELECT id FROM offers WHERE initiator_id = $1 OR responder_id = $1`, [userId])
        .catch(() => []);
      if (userOffers.length > 0) {
        const offerIds = userOffers.map((o) => o.id);
        await manager
          .query(`DELETE FROM messages WHERE offer_id = ANY($1::uuid[])`, [offerIds])
          .catch(() => {});
        await manager
          .query(`DELETE FROM offer_items WHERE offer_id = ANY($1::uuid[])`, [offerIds])
          .catch(() => {});
        await manager
          .query(`DELETE FROM offers WHERE id = ANY($1::uuid[])`, [offerIds])
          .catch(() => {});
      }

      await manager.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    await this.recordAudit(
      actor,
      'USER_DELETED',
      'user',
      userId,
      `Suppression de « ${user.displayName} » (${user.email || user.whatsappNumber})`,
    );
    return { message: `Utilisateur « ${user.displayName} » supprimé définitivement.` };
  }

  // ==================== PRE-PUBLICATION MODERATION & LISTINGS CRUD ====================

  async getAllListings(
    filters: { status?: string; category?: string; search?: string } = {},
    limit = 200,
  ): Promise<any[]> {
    const listings = await this.listingRepo.find({
      relations: { user: true, city: true },
      order: { createdAt: 'DESC' },
      take: limit,
    });

    return listings
      .filter((l) => {
        if (
          filters.status &&
          filters.status !== 'all' &&
          l.status !== filters.status
        ) {
          return false;
        }
        if (
          filters.category &&
          filters.category !== 'all' &&
          l.category !== filters.category
        ) {
          return false;
        }
        if (filters.search) {
          const q = filters.search.toLowerCase();
          const match =
            (l.title || '').toLowerCase().includes(q) ||
            (l.titleAr || '').toLowerCase().includes(q) ||
            (l.description || '').toLowerCase().includes(q) ||
            (l.user?.displayName || '').toLowerCase().includes(q) ||
            (l.city?.name || '').toLowerCase().includes(q);
          if (!match) return false;
        }
        return true;
      })
      .map((l) => ({
        id: l.id,
        title: l.title,
        titleAr: l.titleAr || '',
        description: l.description,
        descriptionAr: l.descriptionAr || '',
        wishesAr: l.wishesAr || [],
        category: l.category,
        condition: l.condition,
        status: l.status,
        rejectionReason: l.rejectionReason || null,
        photos: l.photos || [],
        attributes: l.attributes || {},
        city: l.city?.name || 'Meknès',
        ownerName: l.user?.displayName || 'Membre',
        ownerEmail: l.user?.email || '',
        ownerPhone: l.user?.whatsappNumber || '',
        ownerId: l.user?.id || '',
        createdAt: l.createdAt,
      }));
  }

  async getPendingListings(limit = 100): Promise<any[]> {
    return this.getAllListings({ status: ListingStatus.PENDING_REVIEW }, limit);
  }

  async approveListing(listingId: string, actor?: string): Promise<Listing> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
      relations: { user: true, city: true },
    });
    if (!listing) throw new NotFoundException('Annonce introuvable');

    listing.status = ListingStatus.ACTIVE;
    listing.rejectionReason = null;

    // Ensure Arabic translation is ready before publishing
    if (!listing.titleAr || !this.translationService.isAlreadyArabic(listing.titleAr)) {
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

    const saved = await this.listingRepo.save(listing);

    if (listing.user?.id) {
      await this.notificationsService
        .notifyUser(
          listing.user.id,
          'listing_approved',
          'Annonce approuvée et publiée !',
          `Votre annonce « ${listing.title} » a été validée par l'équipe Trocly et est maintenant visible.`,
          { listingId: listing.id, route: '/my-listings' },
        )
        .catch(() => {});
      this.listingsService
        .notifyMatchingWishlists(saved, listing.user.id)
        .catch(() => {});
    }

    await this.recordAudit(
      actor,
      'LISTING_APPROVED',
      'listing',
      listing.id,
      `Publication approuvée : « ${listing.title} »`,
    );

    return saved;
  }

  async rejectListing(
    listingId: string,
    reason?: string,
    actor?: string,
  ): Promise<Listing> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
      relations: { user: true },
    });
    if (!listing) throw new NotFoundException('Annonce introuvable');

    listing.status = ListingStatus.REJECTED;
    listing.rejectionReason =
      (reason || '').trim() ||
      'Annonce non conforme aux règles de la communauté Trocly.';
    const saved = await this.listingRepo.save(listing);

    if (listing.user?.id) {
      await this.notificationsService
        .notifyUser(
          listing.user.id,
          'listing_rejected',
          'Annonce refusée par la modération',
          `Votre annonce « ${listing.title} » n'a pas été publiée. Motif : ${listing.rejectionReason}`,
          { listingId: listing.id, route: '/my-listings' },
        )
        .catch(() => {});
    }

    await this.recordAudit(
      actor,
      'LISTING_REJECTED',
      'listing',
      listing.id,
      `Refus : « ${listing.title} » (${listing.rejectionReason})`,
    );

    return saved;
  }

  async updateListingStatus(
    listingId: string,
    status: ListingStatus,
    actor?: string,
  ): Promise<Listing> {
    if (status === ListingStatus.ACTIVE) {
      return this.approveListing(listingId, actor);
    }
    const listing = await this.listingRepo.findOne({ where: { id: listingId } });
    if (!listing) throw new NotFoundException('Annonce introuvable');
    listing.status = status;
    const saved = await this.listingRepo.save(listing);
    await this.recordAudit(
      actor,
      'LISTING_STATUS_CHANGED',
      'listing',
      listingId,
      `Statut -> ${status}`,
    );
    return saved;
  }

  async deleteListing(
    listingId: string,
    actor?: string,
  ): Promise<{ message: string }> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
      relations: { user: true },
    });
    if (!listing) throw new NotFoundException('Annonce introuvable');

    await this.dataSource.transaction(async (manager) => {
      await manager
        .query(`DELETE FROM favorites WHERE listing_id = $1`, [listingId])
        .catch(() => {});
      await manager
        .query(`DELETE FROM reports WHERE reported_listing_id = $1`, [listingId])
        .catch(() => {});
      await manager
        .query(
          `UPDATE offers SET status = 'cancelled' WHERE id IN (SELECT offer_id FROM offer_items WHERE listing_id = $1) AND status IN ('pending', 'countered')`,
          [listingId],
        )
        .catch(() => {});
      await manager
        .query(`DELETE FROM offer_items WHERE listing_id = $1`, [listingId])
        .catch(() => {});
      await manager.query(`DELETE FROM listings WHERE id = $1`, [listingId]);
    });

    await this.recordAudit(
      actor,
      'LISTING_DELETED',
      'listing',
      listingId,
      `Suppression définitive : « ${listing.title} »`,
    );

    return { message: `Annonce « ${listing.title} » supprimée définitivement.` };
  }

  async translateAllListings(): Promise<{ translatedCount: number }> {
    const translatedCount = await this.listingsService.backfillArabicTranslations();
    return { translatedCount };
  }

  async getTopUsers(limit = 10): Promise<any[]> {
    const all = await this.getAllUsers(undefined, 100);
    return all
      .sort(
        (a, b) =>
          b.exchangesCount * 3 +
          b.listingsCount -
          (a.exchangesCount * 3 + a.listingsCount),
      )
      .slice(0, limit);
  }

  async getAiAndCyclesOverview() {
    const moderation = this.moderationService.getStats();
    const rejectedListings = await this.listingRepo.find({
      where: { status: ListingStatus.REJECTED },
      relations: { user: true, city: true },
      order: { createdAt: 'DESC' },
      take: 25,
    });
    const activeCycles = await this.cycleRepo
      .find({
        relations: {
          userA: true,
          userB: true,
          userC: true,
          listingA: { city: true },
          listingB: { city: true },
          listingC: { city: true },
        },
        order: { updatedAt: 'DESC' },
        take: 30,
      })
      .catch(() => []);
    const detectedCycles = await this.cyclesService
      .detectCyclesForUser('admin-overview', 15)
      .catch(() => []);

    return {
      moderation,
      rejectedListings: rejectedListings.map((l) => ({
        id: l.id,
        title: l.title,
        category: l.category,
        rejectionReason: l.rejectionReason,
        userName: l.user?.displayName || 'Membre',
        city: l.city?.name || 'Meknès',
        createdAt: l.createdAt,
      })),
      activeCycles: activeCycles.map((c) => ({
        id: c.id,
        status: c.status,
        matchScore: c.matchScore,
        acceptedCount:
          (c.acceptedByA ? 1 : 0) +
          (c.acceptedByB ? 1 : 0) +
          (c.acceptedByC ? 1 : 0),
        userA: c.userA?.displayName || 'A',
        listingA: c.listingA?.title || '',
        userB: c.userB?.displayName || 'B',
        listingB: c.listingB?.title || '',
        userC: c.userC?.displayName || 'C',
        listingC: c.listingC?.title || '',
        meetingPoint: c.suggestedMeetingPoint?.name || '—',
        updatedAt: c.updatedAt,
      })),
      detectedCycles,
    };
  }

  async getSystemHealth() {
    const t0 = Date.now();
    await this.dataSource.query('SELECT 1');
    const dbLatencyMs = Date.now() - t0;
    const wishlistsCount = await this.wishlistRepo.count().catch(() => 0);

    return {
      status: 'healthy',
      dbLatencyMs,
      database: process.env.DATABASE_URL?.includes('neon.tech')
        ? 'Neon PostgreSQL Cloud (SSL)'
        : 'PostgreSQL',
      whatsappConfigured: Boolean(
        process.env.WHATSAPP_PHONE_NUMBER_ID &&
          process.env.WHATSAPP_ACCESS_TOKEN,
      ),
      fcmConfigured: Boolean(
        process.env.FIREBASE_PROJECT_ID ||
          process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      ),
      cloudinaryConfigured: Boolean(
        process.env.CLOUDINARY_CLOUD_NAME || process.env.CLOUDINARY_URL,
      ),
      llmModeration: this.moderationService.getStats(),
      externalChat: this.externalChatService.getProviderInfo(),
      wishlistsCount,
      uptimeSeconds: Math.round(process.uptime()),
      nodeVersion: process.version,
      timestamp: new Date().toISOString(),
    };
  }

  async getPopularCategories(limit = 10): Promise<any[]> {
    const listings = await this.listingRepo.find();
    const categoryCount = new Map();

    for (const listing of listings) {
      categoryCount.set(
        listing.category,
        (categoryCount.get(listing.category) || 0) + 1,
      );
    }

    return Array.from(categoryCount.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([category, count]) => ({ category, count }));
  }

  async resolveReport(
    reportId: string,
    status: ReportStatus,
    archiveListing = false,
    adminNotes?: string,
    actor?: string,
  ): Promise<Report | null> {
    const report = await this.reportRepo.findOne({
      where: { id: reportId },
      relations: { reportedListing: true },
    });
    if (!report) return null;
    report.status = status;
    if (adminNotes !== undefined) {
      report.adminNotes = adminNotes;
    }
    await this.reportRepo.save(report);

    if (archiveListing && report.reportedListing?.id) {
      await this.listingRepo.update(report.reportedListing.id, {
        status: ListingStatus.ARCHIVED,
      });
    }
    await this.recordAudit(
      actor,
      'REPORT_RESOLVED',
      'report',
      reportId,
      `Statut=${status}${archiveListing ? ' (annonce archivée)' : ''}`,
    );
    return report;
  }
}
