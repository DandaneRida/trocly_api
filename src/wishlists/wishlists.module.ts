import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Wishlist } from './wishlist.entity';
import { WishlistsService } from './wishlists.service';
import { WishlistsController } from './wishlists.controller';
import { Listing } from '../listings/listing.entity';
import { Favorite } from '../favorites/favorite.entity';
import { User } from '../users/user.entity';
import { AuthModule } from '../auth/auth.module';
import { ContentModerationService } from '../common/content-moderation.service';
import { TranslationService } from '../common/translation.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Wishlist, Listing, Favorite, User]),
    forwardRef(() => AuthModule),
  ],
  providers: [WishlistsService, ContentModerationService, TranslationService],
  controllers: [WishlistsController],
  exports: [WishlistsService, ContentModerationService],
})
export class WishlistsModule {}
