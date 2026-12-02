import { Controller, Get, Patch, Body, Param, UseGuards, Request } from '@nestjs/common';
import { ProfileService } from './profile.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('users')
export class UsersController {
  constructor(private readonly profileService: ProfileService) {}

  /**
   * Update authenticated user's own profile (displayName, cityId, photo)
   * PATCH /users/me
   */
  @UseGuards(JwtAuthGuard)
  @Patch('me')
  async updateMe(
    @Request() req: any,
    @Body() body: { displayName?: string; cityId?: number; photo?: string },
  ) {
    return this.profileService.updateMe(req.user.sub, body || {});
  }

  /**
   * Public seller profile: trust score, badges, reviews, active listings & eco impact (CO2)
   * GET /users/:id/public-profile
   */
  @Get(':id/public-profile')
  async publicProfile(@Param('id') id: string) {
    return this.profileService.getPublicProfile(id);
  }
}
