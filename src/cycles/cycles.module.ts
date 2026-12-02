import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CycleOffer } from './cycle-offer.entity';
import { CyclesService } from './cycles.service';
import { CyclesController } from './cycles.controller';
import { Listing } from '../listings/listing.entity';
import { User } from '../users/user.entity';
import { Wishlist } from '../wishlists/wishlist.entity';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MessagesModule } from '../messages/messages.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([CycleOffer, Listing, User, Wishlist]),
    AuthModule,
    NotificationsModule,
    forwardRef(() => MessagesModule),
  ],
  providers: [CyclesService],
  controllers: [CyclesController],
  exports: [CyclesService],
})
export class CyclesModule {}
