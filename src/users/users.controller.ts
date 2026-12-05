import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  ParseUUIDPipe,
  UseGuards,
  Request,
} from '@nestjs/common';
import { ProfileService } from './profile.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('users')
export class UsersController {
  constructor(private readonly profileService: ProfileService) {}

  /**
   * Update authenticated user's own profile (displayName, cityId, photo, whatsappNumber)
   * PATCH /users/me
   */
  @UseGuards(JwtAuthGuard)
  @Patch('me')
  async updateMe(
    @Request() req: any,
    @Body()
    body: {
      displayName?: string;
      cityId?: number;
      photo?: string;
      whatsappNumber?: string;
    },
  ) {
    return this.profileService.updateMe(req.user.sub, body || {});
  }

  /**
   * List users blocked by the authenticated user
   * GET /users/me/blocked
   */
  @UseGuards(JwtAuthGuard)
  @Get('me/blocked')
  async getMyBlockedUsers(@Request() req: any) {
    return this.profileService.getBlockedUsers(req.user.sub);
  }

  /**
   * Block a user (stops offers, chat messages, and hides listings)
   * POST /users/:id/block
   */
  @UseGuards(JwtAuthGuard)
  @Post(':id/block')
  async blockUser(@Request() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.profileService.blockUser(req.user.sub, id);
  }

  /**
   * Unblock a previously blocked user
   * DELETE /users/:id/block
   */
  @UseGuards(JwtAuthGuard)
  @Delete(':id/block')
  async unblockUser(@Request() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.profileService.unblockUser(req.user.sub, id);
  }

  /**
   * Public seller profile: trust score, badges, reviews, active listings & eco impact (CO2)
   * GET /users/:id/public-profile
   */
  @Get(':id/public-profile')
  async publicProfile(@Param('id', ParseUUIDPipe) id: string) {
    return this.profileService.getPublicProfile(id);
  }
}
