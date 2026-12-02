import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './user.entity';
import { Listing, ListingStatus } from '../listings/listing.entity';
import { Review } from '../reviews/review.entity';
import { City } from '../cities/city.entity';
import { sanitizeUser } from '../auth/auth.service';

// Estimated environmental savings per reused item (kg CO2 avoided / kg waste avoided)
const ECO_FACTORS: Record<string, { co2: number; waste: number }> = {
  'vêtements': { co2: 8, waste: 0.6 },
  'électronique': { co2: 40, waste: 1.5 },
  'maison': { co2: 15, waste: 4 },
  'véhicules': { co2: 120, waste: 15 },
  'sport': { co2: 12, waste: 2 },
  'livres': { co2: 2, waste: 0.5 },
  'bricolage': { co2: 10, waste: 3 },
};

@Injectable()
export class ProfileService {
  constructor(
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Listing) private listingRepo: Repository<Listing>,
    @InjectRepository(Review) private reviewRepo: Repository<Review>,
    @InjectRepository(City) private cityRepo: Repository<City>,
  ) {}

  async updateMe(
    userId: string,
    body: { displayName?: string; cityId?: number; photo?: string },
  ) {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: { city: true },
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable.');

    if (body.displayName !== undefined) {
      const cleanName = body.displayName.trim();
      if (cleanName.length < 2) {
        throw new BadRequestException('Le nom doit contenir au moins 2 caractères.');
      }
      user.displayName = cleanName.slice(0, 80);
    }
    if (body.cityId !== undefined) {
      const city = await this.cityRepo.findOne({ where: { id: Number(body.cityId) } });
      if (!city) throw new BadRequestException('Ville introuvable.');
      user.city = city;
    }
    if (body.photo !== undefined) {
      user.photo = body.photo.trim();
    }

    const saved = await this.userRepo.save(user);
    return sanitizeUser(saved);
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
    const exchanged = listings.filter((l) => l.status === ListingStatus.EXCHANGED);

    let co2 = 0;
    let waste = 0;
    for (const l of exchanged) {
      const f = ECO_FACTORS[(l.category || '').toLowerCase()] || { co2: 10, waste: 2 };
      co2 += f.co2;
      waste += f.waste;
    }

    let reviews: Review[] = [];
    try {
      reviews = await this.reviewRepo.find({
        where: { reviewee: { id: userId }, isRevealed: true },
        relations: { reviewer: true },
        order: { createdAt: 'DESC' },
        take: 20,
      });
    } catch {}
    const totalReviews = reviews.length;
    const avgRating =
      totalReviews > 0
        ? reviews.reduce((s, r) => s + (r.rating || 0), 0) / totalReviews
        : 0;

    const trustScore = Math.min(
      100,
      Math.round(
        40 +
          (user.whatsappVerified ? 15 : 0) +
          Math.min(exchanged.length, 6) * 5 +
          (totalReviews > 0 ? (avgRating / 5) * 15 : 0),
      ),
    );

    const badges: Array<{ key: string; labelFr: string; labelAr: string }> = [];
    if (user.whatsappVerified) {
      badges.push({ key: 'verified', labelFr: 'Vérifié', labelAr: 'موثّق' });
    }
    if (exchanged.length >= 1) {
      badges.push({ key: 'first_swap', labelFr: 'Premier troc', labelAr: 'أول مقايضة' });
    }
    if (exchanged.length >= 3) {
      badges.push({ key: 'trader', labelFr: 'Troqueur confirmé', labelAr: 'مقايض محترف' });
    }
    if (co2 >= 50) {
      badges.push({ key: 'eco', labelFr: 'Ambassadeur Éco 🌱', labelAr: 'سفير البيئة 🌱' });
    }
    if (totalReviews >= 3 && avgRating >= 4.5) {
      badges.push({ key: 'top_rated', labelFr: 'Très bien noté ⭐', labelAr: 'تقييم ممتاز ⭐' });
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
        exchangesCompleted: exchanged.length,
        totalReviews,
        avgRating: Math.round(avgRating * 10) / 10,
      },
      eco: {
        co2SavedKg: Math.round(co2 * 10) / 10,
        wasteAvoidedKg: Math.round(waste * 10) / 10,
        itemsReused: exchanged.length,
      },
      badges,
      reviews: reviews.map((r) => ({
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
