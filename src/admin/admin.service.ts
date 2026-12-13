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
import { safeEqual } from '../common/security.util';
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
    if (!cleanEmail || !cleanPass) {
      throw new UnauthorizedException('Identifiants administrateur invalides');
    }

    // Env-configured super-admin ONLY when explicitly set (zero hardcoded fallback password!)
    const envEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const envPassword = (process.env.ADMIN_PASSWORD || '').trim();

    if (
      envEmail &&
      envPassword &&
      safeEqual(cleanEmail, envEmail) &&
      safeEqual(cleanPass, envPassword)
    ) {
      const accessToken = this.jwtService.sign(
        { sub: 'trocly-admin', role: 'super_admin', email: envEmail },
        { expiresIn: '12h' },
      );

      return {
        accessToken,
        admin: {
          email: envEmail,
          name: 'Administrateur Trocly',
          role: 'super_admin',
        },
      };
    }

    // Allow any DB user promoted to role === 'admin' / 'super_admin' (explicitly select passwordHash)
    const dbAdmin = await this.userRepo
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('LOWER(user.email) = LOWER(:email)', { email: cleanEmail })
      .getOne();

    if (
      dbAdmin &&
      (dbAdmin.role === 'admin' || dbAdmin.role === 'super_admin') &&
      dbAdmin.isActive !== false &&
      verifyPassword(cleanPass, dbAdmin.passwordHash)
    ) {
      const accessToken = this.jwtService.sign(
        { sub: dbAdmin.id, role: dbAdmin.role, email: dbAdmin.email },
        { expiresIn: '12h' },
      );
      return {
        accessToken,
        admin: {
          id: dbAdmin.id,
          email: dbAdmin.email,
          name: dbAdmin.displayName,
          role: dbAdmin.role,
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
    const [
      totalUsers,
      verifiedUsers,
      suspendedUsers,
      newUsersThisWeekRows,
      totalListings,
      pendingReviewListings,
      activeListings,
      rejectedListings,
      exchangedListings,
      totalOffers,
      pendingOffers,
      acceptedOffers,
      rejectedOffers,
      totalMeetings,
      proposedMeetings,
      acceptedMeetings,
      validatedMeetings,
      cancelledMeetings,
      reviewAggRows,
      totalReports,
      pendingReports,
      resolvedReports,
    ] = await Promise.all([
      this.userRepo.count(),
      this.userRepo.count({ where: { whatsappVerified: true } }),
      this.userRepo.count({ where: { isActive: false } }),
      this.dataSource
        .query(
          `SELECT COUNT(*)::int AS cnt FROM users WHERE created_at >= NOW() - INTERVAL '7 days'`,
        )
        .catch(() => [{ cnt: 0 }]),
      this.listingRepo.count(),
      this.listingRepo.count({ where: { status: ListingStatus.PENDING_REVIEW } }),
      this.listingRepo.count({ where: { status: ListingStatus.ACTIVE } }),
      this.listingRepo.count({ where: { status: ListingStatus.REJECTED } }),
      this.listingRepo.count({ where: { status: ListingStatus.EXCHANGED } }),
      this.offerRepo.count(),
      this.offerRepo.count({ where: { status: OfferStatus.PENDING } }),
      this.offerRepo.count({ where: { status: OfferStatus.ACCEPTED } }),
      this.offerRepo.count({ where: { status: OfferStatus.REJECTED } }),
      this.meetingRepo.count(),
      this.meetingRepo.count({ where: { status: MeetingStatus.PROPOSED } }),
      this.meetingRepo.count({ where: { status: MeetingStatus.ACCEPTED } }),
      this.meetingRepo.count({ where: { status: MeetingStatus.VALIDATED } }),
      this.meetingRepo.count({ where: { status: MeetingStatus.CANCELLED } }),
      this.dataSource
        .query(
          `SELECT COUNT(*)::int AS total, COALESCE(ROUND(AVG(rating)::numeric, 1), 0)::float AS avg FROM reviews`,
        )
        .catch(() => [{ total: 0, avg: 0 }]),
      this.reportRepo.count(),
      this.reportRepo.count({ where: { status: ReportStatus.PENDING } }),
      this.reportRepo.count({ where: { status: ReportStatus.RESOLVED } }),
    ]);

    const totalReviews = Number(reviewAggRows?.[0]?.total || 0);
    const averageRating = Number(reviewAggRows?.[0]?.avg || 0);
    const newThisWeek = Number(newUsersThisWeekRows?.[0]?.cnt || 0);

    return {
      users: {
        total: totalUsers,
        verifiedWhatsapp: verifiedUsers,
        suspended: suspendedUsers,
        activeToday: totalUsers - suspendedUsers,
        newThisWeek,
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
    const safeLimit = Math.min(Math.max(limit || 200, 1), 500);
    const qb = this.userRepo
      .createQueryBuilder('u')
      .leftJoinAndSelect('u.city', 'city')
      .orderBy('u.createdAt', 'DESC')
      .take(safeLimit);

    if (search && search.trim()) {
      const q = `%${search.trim().replace(/[%_\\]/g, '\\$&')}%`;
      qb.andWhere(
        `(u.display_name ILIKE :q OR u.email ILIKE :q OR u.whatsapp_number ILIKE :q OR city.name ILIKE :q)`,
        { q },
      );
    }

    const users = await qb.getMany();
    if (users.length === 0) return [];
    const userIds = users.map((u) => u.id);

    const [listingAgg, reviewAgg, meetingAgg, reportAgg] = await Promise.all([
      this.dataSource
        .query(
          `SELECT user_id,
                  COUNT(*)::int AS total,
                  COUNT(*) FILTER (WHERE status = 'active')::int AS active
           FROM listings
           WHERE user_id = ANY($1::uuid[])
           GROUP BY user_id`,
          [userIds],
        )
        .catch(() => []),
      this.dataSource
        .query(
          `SELECT reviewee_id AS user_id,
                  COUNT(*)::int AS cnt,
                  ROUND(AVG(rating)::numeric, 1)::float AS avg
           FROM reviews
           WHERE reviewee_id = ANY($1::uuid[])
           GROUP BY reviewee_id`,
          [userIds],
        )
        .catch(() => []),
      this.dataSource
        .query(
          `SELECT uid AS user_id, COUNT(*)::int AS cnt
           FROM (
             SELECT initiator_id AS uid FROM meetings WHERE status IN ('validated', 'completed') AND initiator_id = ANY($1::uuid[])
             UNION ALL
             SELECT responder_id AS uid FROM meetings WHERE status IN ('validated', 'completed') AND responder_id = ANY($1::uuid[])
           ) t
           GROUP BY uid`,
          [userIds],
        )
        .catch(() => []),
      this.dataSource
        .query(
          `SELECT uid AS user_id,
                  COUNT(DISTINCT report_id)::int AS total,
                  COUNT(DISTINCT report_id) FILTER (WHERE status <> 'resolved')::int AS pending
           FROM (
             SELECT r.id AS report_id, r.status, r.reported_user_id AS uid
             FROM reports r
             WHERE r.reported_user_id = ANY($1::uuid[])
             UNION ALL
             SELECT r.id AS report_id, r.status, l.user_id AS uid
             FROM reports r
             JOIN listings l ON l.id = r.reported_listing_id
             WHERE l.user_id = ANY($1::uuid[])
           ) rep
           GROUP BY uid`,
          [userIds],
        )
        .catch(() => []),
    ]);

    const listingMap = new Map<string, { total: number; active: number }>();
    for (const r of listingAgg) {
      listingMap.set(r.user_id, {
        total: Number(r.total || 0),
        active: Number(r.active || 0),
      });
    }
    const reviewMap = new Map<string, { cnt: number; avg: number | null }>();
    for (const r of reviewAgg) {
      reviewMap.set(r.user_id, {
        cnt: Number(r.cnt || 0),
        avg: r.cnt > 0 ? Number(r.avg) : null,
      });
    }
    const meetingMap = new Map<string, number>();
    for (const r of meetingAgg) {
      meetingMap.set(r.user_id, Number(r.cnt || 0));
    }
    const reportMap = new Map<string, { total: number; pending: number }>();
    for (const r of reportAgg) {
      reportMap.set(r.user_id, {
        total: Number(r.total || 0),
        pending: Number(r.pending || 0),
      });
    }

    return users.map((u) => {
      const lStat = listingMap.get(u.id);
      const rStat = reviewMap.get(u.id);
      const repStat = reportMap.get(u.id);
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
        listingsCount: lStat?.total || 0,
        activeListingsCount: lStat?.active || 0,
        exchangesCount: meetingMap.get(u.id) || 0,
        reviewsCount: rStat?.cnt || 0,
        averageRating: rStat?.avg ?? null,
        reportsCount: repStat?.total || 0,
        pendingReportsCount: repStat?.pending || 0,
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

  async createUser(
    data: {
      displayName: string;
      email?: string;
      password?: string;
      whatsappNumber: string;
      cityId?: number;
      role?: string;
      whatsappVerified?: boolean;
    },
    actor?: string,
  ) {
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
    await this.recordAudit(
      actor,
      'create_user',
      'user',
      saved.id,
      `role=${saved.role}, email=${saved.email || ''}`,
    );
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
    actor?: string,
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
    if (
      data.isActive === false ||
      (data.password && data.password.trim().length >= 6)
    ) {
      await this.dataSource
        .query(
          `UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
          [saved.id],
        )
        .catch(() => {});
    }
    await this.recordAudit(
      actor,
      'update_user',
      'user',
      saved.id,
      `role=${saved.role}, active=${saved.isActive}`,
    );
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
      // Use PostgreSQL SAVEPOINTs around optional table cleanups so a missing table
      // never aborts the enclosing transaction with SQLSTATE 25P02.
      let spIdx = 0;
      const safeExec = async (sql: string, params: any[]) => {
        const sp = `sp_del_u_${++spIdx}`;
        await manager.query(`SAVEPOINT ${sp}`);
        try {
          await manager.query(sql, params);
          await manager.query(`RELEASE SAVEPOINT ${sp}`);
        } catch {
          await manager.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        }
      };

      // Delete user's listings safely first
      const userListings: Array<{ id: string }> = await manager.query(
        `SELECT id FROM listings WHERE user_id = $1`,
        [userId],
      );
      const listingIds = userListings.map((l) => l.id);

      if (listingIds.length > 0) {
        await safeExec(`DELETE FROM favorites WHERE listing_id = ANY($1::uuid[])`, [listingIds]);
        await safeExec(`DELETE FROM reports WHERE reported_listing_id = ANY($1::uuid[])`, [listingIds]);
        await safeExec(`DELETE FROM offer_items WHERE listing_id = ANY($1::uuid[])`, [listingIds]);
        await safeExec(
          `DELETE FROM cycle_offers WHERE listing_a_id = ANY($1::uuid[]) OR listing_b_id = ANY($1::uuid[]) OR listing_c_id = ANY($1::uuid[])`,
          [listingIds],
        );
        await manager.query(`DELETE FROM listings WHERE id = ANY($1::uuid[])`, [listingIds]);
      }

      // Clean user-level dependencies
      await safeExec(`DELETE FROM refresh_tokens WHERE user_id = $1`, [userId]);
      await safeExec(`DELETE FROM favorites WHERE user_id = $1`, [userId]);
      await safeExec(`DELETE FROM wishlists WHERE user_id = $1`, [userId]);
      await safeExec(`DELETE FROM user_blocks WHERE blocker_id = $1 OR blocked_id = $1`, [userId]);
      await safeExec(
        `DELETE FROM cycle_offers WHERE user_a_id = $1 OR user_b_id = $1 OR user_c_id = $1`,
        [userId],
      );
      await safeExec(`DELETE FROM device_tokens WHERE user_id = $1`, [userId]);
      await safeExec(`DELETE FROM notifications WHERE user_id = $1`, [userId]);
      await safeExec(`DELETE FROM messages WHERE sender_id = $1`, [userId]);
      await safeExec(`DELETE FROM reviews WHERE reviewer_id = $1 OR reviewee_id = $1`, [userId]);
      await safeExec(`DELETE FROM reports WHERE reporter_id = $1 OR reported_user_id = $1`, [userId]);
      await safeExec(`DELETE FROM meetings WHERE initiator_id = $1 OR responder_id = $1`, [userId]);

      const userOffers: Array<{ id: string }> = await manager
        .query(`SELECT id FROM offers WHERE initiator_id = $1 OR responder_id = $1`, [userId])
        .catch(() => []);
      if (userOffers.length > 0) {
        const offerIds = userOffers.map((o) => o.id);
        await safeExec(`DELETE FROM messages WHERE offer_id = ANY($1::uuid[])`, [offerIds]);
        await safeExec(`DELETE FROM offer_items WHERE offer_id = ANY($1::uuid[])`, [offerIds]);
        await safeExec(`DELETE FROM offers WHERE id = ANY($1::uuid[])`, [offerIds]);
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
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .leftJoinAndSelect('l.user', 'user')
      .leftJoinAndSelect('l.city', 'city')
      .orderBy('l.createdAt', 'DESC')
      .take(Math.min(Math.max(limit || 200, 1), 500));

    if (filters.status && filters.status !== 'all') {
      qb.andWhere('l.status = :status', { status: filters.status });
    }
    if (filters.category && filters.category !== 'all') {
      qb.andWhere('l.category = :category', { category: filters.category });
    }
    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().replace(/[%_\\]/g, '\\$&')}%`;
      qb.andWhere(
        `(l.title ILIKE :q OR l.title_ar ILIKE :q OR l.description ILIKE :q OR user.display_name ILIKE :q OR city.name ILIKE :q)`,
        { q },
      );
    }

    const listings = await qb.getMany();

    return listings.map((l) => ({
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
    const safeLimit = Math.min(Math.max(limit || 10, 1), 50);
    const rows = await this.listingRepo
      .createQueryBuilder('l')
      .select('l.category', 'category')
      .addSelect('COUNT(*)::int', 'count')
      .where('l.category IS NOT NULL')
      .groupBy('l.category')
      .orderBy('COUNT(*)', 'DESC')
      .limit(safeLimit)
      .getRawMany<{ category: string; count: string | number }>();

    return rows.map((r) => ({
      category: r.category,
      count: Number(r.count || 0),
    }));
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
