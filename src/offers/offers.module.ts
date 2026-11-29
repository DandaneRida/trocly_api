import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Offer } from './offer.entity';
import { OfferItem } from './offer-item.entity';
import { OffersService } from './offers.service';
import { OffersController } from './offers.controller';
import { Listing } from '../listings/listing.entity';
import { User } from '../users/user.entity';
import { AuthModule } from '../auth/auth.module';
import { ContentModerationService } from '../common/content-moderation.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Offer, OfferItem, Listing, User]),
    AuthModule,
  ],
  providers: [OffersService, ContentModerationService],
  controllers: [OffersController],
  exports: [OffersService],
})
export class OffersModule {}
