import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Meeting } from './meeting.entity';
import { MeetingsService } from './meetings.service';
import { OptimalMeetingService } from './optimal-meeting.service';
import { MeetingsController } from './meetings.controller';
import { Offer } from '../offers/offer.entity';
import { Listing } from '../listings/listing.entity';
import { User } from '../users/user.entity';
import { AuthModule } from '../auth/auth.module';
import { MessagesModule } from '../messages/messages.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Meeting, Offer, Listing, User]),
    AuthModule,
    forwardRef(() => MessagesModule),
  ],
  providers: [MeetingsService, OptimalMeetingService],
  controllers: [MeetingsController],
  exports: [MeetingsService, OptimalMeetingService],
})
export class MeetingsModule {}
