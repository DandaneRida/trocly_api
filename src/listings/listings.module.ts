import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Listing } from './listing.entity';
import { ListingsService } from './listings.service';
import { ListingsController } from './listings.controller';
import { User } from '../users/user.entity';
import { City } from '../cities/city.entity';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TranslationService } from '../common/translation.service';
import { ContentModerationService } from '../common/content-moderation.service';
import { WishlistsModule } from '../wishlists/wishlists.module';
import { AiBarterAssistantService } from './ai-barter-assistant.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Listing, User, City]),
    AuthModule,
    NotificationsModule,
    WishlistsModule,
  ],
  providers: [
    ListingsService,
    TranslationService,
    ContentModerationService,
    AiBarterAssistantService,
  ],
  controllers: [ListingsController],
  exports: [
    ListingsService,
    TranslationService,
    ContentModerationService,
    AiBarterAssistantService,
  ],
})
export class ListingsModule {}
