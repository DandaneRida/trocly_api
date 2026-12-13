import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  ParseUUIDPipe,
  Body,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { WishlistsService } from './wishlists.service';
import { CreateWishlistDto } from './dto/wishlist.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('wishlists')
@UseGuards(JwtAuthGuard)
export class WishlistsController {
  constructor(private readonly wishlistsService: WishlistsService) {}

  @Get('me')
  async getMyWishlists(@Request() req: any) {
    return this.wishlistsService.getUserWishlists(req.user.sub);
  }

  @Post()
  async createWishlist(
    @Request() req: any,
    @Body() body: CreateWishlistDto,
  ) {
    return this.wishlistsService.createWishlistItem(req.user.sub, body);
  }

  @Delete(':id')
  async deleteWishlist(@Request() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.wishlistsService.deleteWishlistItem(req.user.sub, id);
  }

  @Get('recommendations')
  async getRecommendations(
    @Request() req: any,
    @Query('limit') limit = '12',
  ) {
    return this.wishlistsService.getRecommendationsForUser(
      req.user.sub,
      Math.min(30, Math.max(1, parseInt(limit, 10) || 12)),
    );
  }
}
