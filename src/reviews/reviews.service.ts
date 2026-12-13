import {
  Injectable,
  OnModuleInit,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Review } from './review.entity';
import { Meeting, MeetingStatus } from '../meetings/meeting.entity';
import { User } from '../users/user.entity';
import { calculateTrustScore } from '../users/trust-score';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification.entity';
import { sanitizeReviewForPublic } from '../common/security.util';

@Injectable()
export class ReviewsService implements OnModuleInit {
  constructor(
    @InjectRepository(Review) private reviewRepo: Repository<Review>,
    @InjectRepository(Meeting) private meetingRepo: Repository<Meeting>,
    @InjectRepository(User) private userRepo: Repository<User>,
    private dataSource: DataSource,
    private notificationsService: NotificationsService,
  ) {}

  async onModuleInit() {
    await this.dataSource.query(`
      ALTER TABLE reviews
        ADD COLUMN IF NOT EXISTS tags jsonb,
        ADD COLUMN IF NOT EXISTS is_revealed boolean NOT NULL DEFAULT false;
    `);
  }

  /**
   * D5 - Post a mutual review after double-scan QR validation.
   * Blind reveal: reviews become visible once both sides submit (or after 7 days).
   */
  async createReview(
    meetingId: string,
    reviewerId: string,
    data: {
      rating: number;
      comment?: string;
      tags?: string[];
    },
  ): Promise<Review> {
    if (
      typeof data.rating !== 'number' ||
      !Number.isInteger(data.rating) ||
      data.rating < 1 ||
      data.rating > 5
    ) {
      throw new BadRequestException(
        'La note doit être un entier compris entre 1 et 5',
      );
    }

    const runCreate = async (
      rRepo: Repository<Review>,
      mRepo: Repository<Meeting>,
    ) => {
      const meeting = await mRepo.findOne({
        where: { id: meetingId },
        relations: { initiator: true, responder: true },
      });

      if (!meeting) throw new NotFoundException('Rendez-vous introuvable');
      if (
        meeting.status !== MeetingStatus.VALIDATED &&
        meeting.status !== MeetingStatus.COMPLETED
      ) {
        throw new BadRequestException(
          "Vous ne pouvez évaluer qu'un échange validé par QR",
        );
      }

      const isParticipant =
        meeting.initiator?.id === reviewerId ||
        meeting.responder?.id === reviewerId;
      if (!isParticipant) {
        throw new ForbiddenException("Vous n'avez pas participé à cet échange");
      }

      const revieweeId =
        meeting.initiator.id === reviewerId
          ? meeting.responder.id
          : meeting.initiator.id;

      const existing = await rRepo.findOne({
        where: {
          meeting: { id: meetingId },
          reviewer: { id: reviewerId },
        },
      });
      if (existing) {
        throw new BadRequestException('Vous avez déjà évalué cet échange');
      }

      const partnerReview = await rRepo.findOne({
        where: {
          meeting: { id: meetingId },
          reviewer: { id: revieweeId },
        },
      });

      const bothDone = !!partnerReview;

      const review = rRepo.create({
        meeting: { id: meetingId } as any,
        reviewer: { id: reviewerId } as any,
        reviewee: { id: revieweeId } as any,
        rating: data.rating,
        comment: data.comment?.trim() || '',
        tags: Array.isArray(data.tags) ? data.tags : [],
        isRevealed: bothDone,
      });

      const saved = await rRepo.save(review);

      if (bothDone && partnerReview) {
        partnerReview.isRevealed = true;
        await rRepo.save(partnerReview);

        meeting.status = MeetingStatus.COMPLETED;
        await mRepo.save(meeting);
      }

      return { saved, bothDone, revieweeId };
    };

    const { saved, bothDone, revieweeId } =
      typeof this.dataSource?.transaction === 'function'
        ? await this.dataSource.transaction(async (manager) => {
            await manager
              .createQueryBuilder(Meeting, 'm')
              .setLock('pessimistic_write')
              .where('m.id = :id', { id: meetingId })
              .getOne();
            return runCreate(
              manager.getRepository(Review),
              manager.getRepository(Meeting),
            );
          })
        : await runCreate(this.reviewRepo, this.meetingRepo);

    if (bothDone) {
      for (const uid of [reviewerId, revieweeId]) {
        this.notificationsService
          .notifyUser(
            uid,
            NotificationType.REVIEW_RECEIVED,
            'Vos avis mutuels sont publiés',
            'Les deux participants ont laissé leur avis. Consultez votre profil.',
            { meetingId, route: '/profile' },
          )
          .catch(() => {});
      }
    } else {
      this.notificationsService
        .notifyUser(
          revieweeId,
          NotificationType.REVIEW_RECEIVED,
          "Votre partenaire a évalué l'échange",
          'Laissez votre avis pour découvrir le sien.',
          { meetingId, route: `/review/${meetingId}` },
        )
        .catch(() => {});
    }

    return saved;
  }

  /**
   * Visible reviews received by a user (revealed OR older than 7 days)
   */
  async getUserReviews(userId: string): Promise<Review[]> {
    const all = await this.reviewRepo.find({
      where: { reviewee: { id: userId } },
      relations: { reviewer: true, meeting: true },
      order: { createdAt: 'DESC' },
    });
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return all
      .filter(
        (r) => r.isRevealed || new Date(r.createdAt).getTime() <= sevenDaysAgo,
      )
      .map((r) => sanitizeReviewForPublic(r));
  }

  async getReviewsGivenByUser(userId: string): Promise<Review[]> {
    const all = await this.reviewRepo.find({
      where: { reviewer: { id: userId } },
      relations: { reviewee: true, meeting: true },
      order: { createdAt: 'DESC' },
    });
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return all
      .filter(
        (r) => r.isRevealed || new Date(r.createdAt).getTime() <= sevenDaysAgo,
      )
      .map((r) => sanitizeReviewForPublic(r));
  }

  /**
   * D5 + E1 - User trust score and review statistics
   */
  async getUserStats(userId: string): Promise<{
    userId: string;
    averageRating: number;
    totalReviews: number;
    completedExchanges: number;
    trustScore: number;
    reviews: Review[];
  }> {
    const [reviews, completedExchanges, user] = await Promise.all([
      this.getUserReviews(userId),
      this.meetingRepo.count({
        where: [
          { initiator: { id: userId }, status: MeetingStatus.VALIDATED },
          { responder: { id: userId }, status: MeetingStatus.VALIDATED },
          { initiator: { id: userId }, status: MeetingStatus.COMPLETED },
          { responder: { id: userId }, status: MeetingStatus.COMPLETED },
        ],
      }),
      typeof this.userRepo?.findOne === 'function'
        ? this.userRepo.findOne({ where: { id: userId } })
        : Promise.resolve(null),
    ]);

    const averageRating =
      reviews.length > 0
        ? reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length
        : 0;

    const trustScore = calculateTrustScore({
      whatsappVerified: Boolean(user?.whatsappVerified),
      completedExchanges,
      averageRating,
      totalReviews: reviews.length,
    });

    return {
      userId,
      averageRating: Math.round(averageRating * 10) / 10,
      totalReviews: reviews.length,
      completedExchanges,
      trustScore,
      reviews,
    };
  }

  async getReviewForMeeting(
    meetingId: string,
    reviewerId: string,
  ): Promise<Review | null> {
    const review = await this.reviewRepo.findOne({
      where: {
        meeting: { id: meetingId },
        reviewer: { id: reviewerId },
      },
      relations: { reviewer: true, reviewee: true, meeting: true },
    });
    return review ? sanitizeReviewForPublic(review) : null;
  }
}
