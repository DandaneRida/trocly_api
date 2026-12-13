import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { User } from './user.entity';
import { Listing, ListingStatus } from '../listings/listing.entity';
import { Review } from '../reviews/review.entity';
import { Meeting, MeetingStatus } from '../meetings/meeting.entity';
import { City } from '../cities/city.entity';
import { sanitizeUser } from '../auth/auth.service';
import { calculateTrustScore } from './trust-score';
import { getEcoFactor } from '../common/trust-score.util';

@Injectable()
export class ProfileService implements OnModuleInit {
  constructor(
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Listing) private listingRepo: Repository<Listing>,
    @InjectRepository(Review) private reviewRepo: Repository<Review>,
    @InjectRepository(City) private cityRepo: Repository<City>,
    @InjectRepository(Meeting) private meetingRepo: Repository<Meeting>,
    @Optional() private dataSource?: DataSource,
  ) {}

  async onModuleInit() {
    if (!this.dataSource) return;
    try {
      await this.dataSource.query(`
        CREATE TABLE IF NOT EXISTS user_blocks (
          blocker_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          blocked_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (blocker_id, blocked_id)
        );
        CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked
          ON user_blocks (blocked_id);
      `);
    } catch {
      // Ignore if DB not ready during unit tests
    }
  }

  private normalizeMoroccanWhatsapp(raw: string): string {
    const digits = raw.replace(/[^\d+]/g, '');
    let clean = digits.startsWith('+') ? digits.slice(1) : digits;
    if (clean.startsWith('00212')) clean = `212${clean.slice(5)}`;
    else if (clean.startsWith('0') && clean.length === 10) {
      clean = `212${clean.slice(1)}`;
    } else if (/^[5-7]\d{8}$/.test(clean)) {
      clean = `212${clean}`;
    }
    if (!/^212[5-7]\d{8}$/.test(clean)) {
      throw new BadRequestException(
        'Numéro WhatsApp marocain invalide (ex: +212 6XX XX XX XX).',
      );
    }
    return `+${clean}`;
  }

  async updateMe(
    userId: string,
    body: {
      displayName?: string;
      cityId?: number;
      photo?: string;
      whatsappNumber?: string;
    },
  ) {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: { city: true },
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable.');

    if (body.displayName !== undefined) {
      const cleanName = body.displayName.trim();
      if (cleanName.length < 2) {
        throw new BadRequestException(
          'Le nom doit contenir au moins 2 caractères.',
        );
      }
      user.displayName = cleanName.slice(0, 80);
    }
    if (body.cityId !== undefined) {
      const city = await this.cityRepo.findOne({
        where: { id: Number(body.cityId) },
      });
      if (!city) throw new BadRequestException('Ville introuvable.');
      user.city = city;
    }
    if (body.photo !== undefined) {
      const cleanPhoto = body.photo.trim();
      if (
        cleanPhoto &&
        !cleanPhoto.startsWith('/uploads/') &&
        !cleanPhoto.startsWith('https://') &&
        !cleanPhoto.startsWith('http://')
      ) {
        throw new BadRequestException("URL de photo de profil invalide.");
      }
      user.photo = cleanPhoto;
    }
    if (
      body.whatsappNumber !== undefined &&
      body.whatsappNumber.trim() !== ''
    ) {
      const normalized = this.normalizeMoroccanWhatsapp(body.whatsappNumber);
      const existingOwner = await this.userRepo.findOne({
        where: { whatsappNumber: normalized },
      });
      if (existingOwner && existingOwner.id !== user.id) {
        throw new ConflictException(
          'Ce numéro WhatsApp est déjà associé à un autre compte.',
        );
      }
      if (user.whatsappNumber !== normalized) {
        user.whatsappNumber = normalized;
        // Require fresh OTP verification whenever phone number changes
        user.whatsappVerified = false;
      }
    }

    const saved = await this.userRepo.save(user);
    return sanitizeUser(saved);
  }

  async getBlockedUsers(blockerId: string) {
    if (!this.dataSource) return [];
    const rows = await this.dataSource.query(
      `SELECT u.id, u.display_name AS "displayName", u.photo, b.created_at AS "blockedAt"
       FROM user_blocks b
       JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = $1
       ORDER BY b.created_at DESC`,
      [blockerId],
    );
    return rows || [];
  }

  async blockUser(blockerId: string, blockedId: string) {
    if (!blockedId || blockerId === blockedId) {
      throw new BadRequestException(
        'Vous ne pouvez pas vous bloquer vous-même.',
      );
    }
    const target = await this.userRepo.findOne({ where: { id: blockedId } });
    if (!target) throw new NotFoundException('Utilisateur introuvable.');
    if (this.dataSource) {
      await this.dataSource.query(
        `INSERT INTO user_blocks (blocker_id, blocked_id)
         VALUES ($1, $2)
         ON CONFLICT (blocker_id, blocked_id) DO NOTHING`,
        [blockerId, blockedId],
      );
    }
    return { blocked: true, blockedUserId: blockedId };
  }

  async unblockUser(blockerId: string, blockedId: string) {
    if (this.dataSource) {
      await this.dataSource.query(
        `DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2`,
        [blockerId, blockedId],
      );
    }
    return { blocked: false, blockedUserId: blockedId };
  }

  async getPublicProfile(userId: string) {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: { city: true },
    });
    if (!user || user.isActive === false) {
      throw new NotFoundException('Membre introuvable.');
    }

    const listings = await this.listingRepo.find({
      where: { user: { id: userId } },
      relations: { city: true },
      order: { createdAt: 'DESC' },
      take: 100,
    });

    const active = listings.filter((l) => l.status === ListingStatus.ACTIVE);
    const exchanged = listings.filter(
      (l) => l.status === ListingStatus.EXCHANGED,
    );
    const completedExchanges = await this.meetingRepo.count({
      where: [
        { initiator: { id: userId }, status: MeetingStatus.VALIDATED },
        { responder: { id: userId }, status: MeetingStatus.VALIDATED },
        { initiator: { id: userId }, status: MeetingStatus.COMPLETED },
        { responder: { id: userId }, status: MeetingStatus.COMPLETED },
      ],
    });

    let co2 = 0;
    let waste = 0;
    for (const l of exchanged) {
      const f = getEcoFactor(l.category);
      co2 += f.co2;
      waste += f.waste;
    }

    const allReviews = await this.reviewRepo.find({
      where: { reviewee: { id: userId } },
      relations: { reviewer: true },
      order: { createdAt: 'DESC' },
    });
    const visibleAfter = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const reviews = allReviews.filter(
      (review) =>
        review.isRevealed ||
        new Date(review.createdAt).getTime() <= visibleAfter,
    );
    const totalReviews = reviews.length;
    const avgRating =
      totalReviews > 0
        ? reviews.reduce((s, r) => s + (r.rating || 0), 0) / totalReviews
        : 0;

    const trustScore = calculateTrustScore({
      whatsappVerified: Boolean(user.whatsappVerified),
      completedExchanges,
      averageRating: avgRating,
      totalReviews,
    });

    const badges: Array<{ key: string; labelFr: string; labelAr: string }> = [];
    if (user.whatsappVerified) {
      badges.push({ key: 'verified', labelFr: 'Vérifié', labelAr: 'موثّق' });
    }
    if (exchanged.length >= 1) {
      badges.push({
        key: 'first_swap',
        labelFr: 'Premier troc',
        labelAr: 'أول مقايضة',
      });
    }
    if (exchanged.length >= 3) {
      badges.push({
        key: 'trader',
        labelFr: 'Troqueur confirmé',
        labelAr: 'مقايض محترف',
      });
    }
    if (co2 >= 50) {
      badges.push({
        key: 'eco',
        labelFr: 'Ambassadeur Éco 🌱',
        labelAr: 'سفير البيئة 🌱',
      });
    }
    if (totalReviews >= 3 && avgRating >= 4.5) {
      badges.push({
        key: 'top_rated',
        labelFr: 'Très bien noté ⭐',
        labelAr: 'تقييم ممتاز ⭐',
      });
    }

    return {
      id: user.id,
      displayName: user.displayName,
      photo: user.photo || null,
      city: user.city?.name || null,
      whatsappVerified: Boolean(user.whatsappVerified),
      memberSince: user.createdAt,
      trustScore,
      stats: {
        activeListings: active.length,
        exchangesCompleted: completedExchanges,
        totalReviews,
        avgRating: Math.round(avgRating * 10) / 10,
      },
      eco: {
        co2SavedKg: Math.round(co2 * 10) / 10,
        wasteAvoidedKg: Math.round(waste * 10) / 10,
        itemsReused: exchanged.length,
      },
      badges,
      reviews: reviews.slice(0, 20).map((r) => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment || '',
        reviewerName: r.reviewer?.displayName || 'Membre',
        createdAt: r.createdAt,
      })),
      listings: active.slice(0, 12).map((l) => ({
        id: l.id,
        title: l.title,
        titleAr: l.titleAr || null,
        category: l.category,
        condition: l.condition,
        city: l.city?.name || null,
        photos: Array.isArray(l.photos) ? l.photos : [],
      })),
    };
  }
}
