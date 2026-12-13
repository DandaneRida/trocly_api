import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersService } from './users.service';
import { ProfileService } from './profile.service';
import { UsersController } from './users.controller';
import { User } from './user.entity';
import { Listing } from '../listings/listing.entity';
import { Review } from '../reviews/review.entity';
import { City } from '../cities/city.entity';
import { Meeting } from '../meetings/meeting.entity';

@Module({
  imports: [TypeOrmModule.forFeature([User, Listing, Review, City, Meeting])],
  providers: [UsersService, ProfileService],
  controllers: [UsersController],
  exports: [UsersService], // Crucial pour que le module Auth puisse l'utiliser
})
export class UsersModule {}
