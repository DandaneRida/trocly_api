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

@Module({
  imports: [
    TypeOrmModule.forFeature([Listing, User, City]),
    AuthModule,
    NotificationsModule,
  ],
  providers: [ListingsService, TranslationService],
  controllers: [ListingsController],
  exports: [ListingsService, TranslationService],
})
export class ListingsModule {}
