import { Controller, Get, Param } from '@nestjs/common';
import { ProfileService } from './profile.service';

@Controller('users')
export class UsersController {
  constructor(private readonly profileService: ProfileService) {}

  /**
   * Public seller profile: trust score, badges, reviews, active listings & eco impact (CO2)
   * GET /users/:id/public-profile
   */
  @Get(':id/public-profile')
  async publicProfile(@Param('id') id: string) {
    return this.profileService.getPublicProfile(id);
  }
}
