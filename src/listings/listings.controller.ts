import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  ParseUUIDPipe,
  Body,
  Query,
  BadRequestException,
  UseGuards,
  Request,
} from '@nestjs/common';
import { ListingsService } from './listings.service';
import { ListingStatus } from './listing.entity';
import { AiChatRequestDto } from './dto/listing.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import { ContentModerationService } from '../common/content-moderation.service';
import { RateLimit } from '../common/guards/rate-limit.guard';
import { CreateListingDto, UpdateListingDto } from '../common/dto/api.dto';
import { AiBarterAssistantService } from './ai-barter-assistant.service';

@Controller('listings')
export class ListingsController {
  constructor(
    private listingsService: ListingsService,
    private moderationService: ContentModerationService,
    private aiAssistantService: AiBarterAssistantService,
  ) {}

  /**
   * Conversational & Voice AI Barter Assistant (Darija, Arabic, French)
   * POST /listings/ai-chat
   */
  @RateLimit(20, 60_000)
  @Post('ai-chat')
  async aiChat(@Body() body: AiChatRequestDto) {
    return this.aiAssistantService.chat(body);
  }

  /**
   * Feature 1 - Live LLM Content & Image Moderation preview endpoint
   * POST /listings/moderate-preview
   */
  /**
   * AI Text Assistant — POST /listings/ai-suggest { title, category? }
   * Suggests category, condition, bilingual description (FR/AR) & 3 barter wish ideas (zero prices).
   */
  @UseGuards(JwtAuthGuard)
  @RateLimit(15, 60_000)
  @Post('ai-suggest')
  async aiSuggest(@Body() body: { title?: string; category?: string }) {
    if (!body?.title || body.title.trim().length < 2) {
      throw new BadRequestException('Saisissez d\'abord un titre (au moins 2 caractères).');
    }
    return this.listingsService.suggestFromTitle(body.title, body.category);
  }

  /**
   * AI Photo Autofill — POST /listings/ai-autofill { imageBase64, mimeType }
   */
  @UseGuards(JwtAuthGuard)
  @RateLimit(10, 60_000)
  @Post('ai-autofill')
  async aiAutofill(@Body() body: { imageBase64?: string; mimeType?: string }) {
    if (!body?.imageBase64) {
      throw new BadRequestException('imageBase64 requis');
    }
    if (body.imageBase64.length > 8 * 1024 * 1024) {
      throw new BadRequestException('Image trop volumineuse.');
    }
    const buf = Buffer.from(body.imageBase64, 'base64');
    return this.moderationService.analyzeListingPhoto(
      buf,
      body.mimeType || 'image/jpeg',
    );
  }

  @UseGuards(JwtAuthGuard)
  @RateLimit(15, 60_000)
  @Post('moderate-preview')
  async moderatePreview(
    @Body()
    body: {
      title?: string;
      description?: string;
      category?: string;
      wishes?: string[];
      imageUrl?: string;
      imageBase64?: string;
      mimeType?: string;
    },
  ) {
    const contextText = [body?.title, body?.description, body?.category]
      .filter(Boolean)
      .join(' | ');
    if (body?.imageBase64) {
      const buf = Buffer.from(body.imageBase64, 'base64');
      return this.moderationService.evaluateImageBuffer(
        buf,
        body.mimeType || 'image/jpeg',
        'preview-image',
        contextText,
      );
    }
    if (body?.imageUrl) {
      return this.moderationService.evaluateImageUrl(body.imageUrl, contextText);
    }
    return this.moderationService.evaluateContent({
      title: body?.title,
      description: body?.description,
      category: body?.category,
      wishes: body?.wishes,
      context: 'listing',
    });
  }

  /**
   * A1 - Get listings (guest or authenticated)
   * GET /listings?cityId=1&category=Electronics&minValue=100&maxValue=5000&page=1&limit=20
   */
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  async getListings(
    @Request() req?: any,
    @Query('cityId') cityId?: string,
    @Query('category') category?: string,
    @Query('condition') condition?: string,
    @Query('minValue') minValue?: string,
    @Query('maxValue') maxValue?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const parsedPage = Math.max(1, parseInt(page || '1', 10) || 1);
    const parsedLimit = Math.min(100, Math.max(1, parseInt(limit || '20', 10) || 20));
    const parsedCityId = cityId ? parseInt(cityId, 10) : undefined;
    const parsedMin = minValue !== undefined ? parseFloat(minValue) : undefined;
    const parsedMax = maxValue !== undefined ? parseFloat(maxValue) : undefined;

    const filters = {
      cityId: parsedCityId && !Number.isNaN(parsedCityId) ? parsedCityId : undefined,
      category,
      condition,
      minValue: parsedMin !== undefined && !Number.isNaN(parsedMin) ? parsedMin : undefined,
      maxValue: parsedMax !== undefined && !Number.isNaN(parsedMax) ? parsedMax : undefined,
      search,
      status: ListingStatus.ACTIVE,
      viewerId: req?.user?.sub,
    };

    const pagination = {
      page: parsedPage,
      limit: parsedLimit,
    };

    return this.listingsService.getListings(filters, pagination);
  }

  /**
   * Get available categories (for filters)
   * GET /listings/meta/categories
   */
  @Get('meta/categories')
  async getCategories() {
    return this.listingsService.getCategories();
  }

  /**
   * Get available conditions (for filters)
   * GET /listings/meta/conditions
   */
  @Get('meta/conditions')
  async getConditions() {
    return this.listingsService.getConditions();
  }

  /**
   * Get user's own listings (authenticated)
   * GET /listings/user/my-listings?status=active
   */
  @UseGuards(JwtAuthGuard)
  @Get('user/my-listings')
  async getUserListings(
    @Request() req: any,
    @Query('status') status?: ListingStatus,
  ) {
    const userId = req.user?.sub;
    if (!userId) {
      throw new BadRequestException('User identification missing from token');
    }

    return this.listingsService.getUserListings(userId, status);
  }

  /**
   * Phase 2.1 - Smart Matching (« Double Coïncidence des Besoins »)
   * GET /listings/matches
   */
  @UseGuards(JwtAuthGuard)
  @Get('matches')
  async getSmartMatches(@Request() req: any, @Query('limit') limit = '10') {
    const userId = req.user?.sub;
    if (!userId) {
      throw new BadRequestException('User identification missing from token');
    }
    return this.listingsService.getSmartMatches(
      userId,
      Math.min(parseInt(limit, 10) || 10, 30),
    );
  }

  /**
   * Similar active listings in the same category/city (no prices)
   * GET /listings/:id/similar
   */
  @Get(':id/similar')
  async getSimilarListings(
    @Param('id', ParseUUIDPipe) listingId: string,
    @Query('limit') limit = '6',
  ) {
    return this.listingsService.getSimilarListings(
      listingId,
      Math.min(parseInt(limit, 10) || 6, 12),
    );
  }

  /**
   * Get single listing details (non-active listings restricted to owner or admin)
   * GET /listings/:id
   */
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  async getListingDetail(
    @Param('id', ParseUUIDPipe) listingId: string,
    @Request() req?: any,
  ) {
    return this.listingsService.getListingById(
      listingId,
      req?.user?.sub,
      req?.user?.role,
    );
  }

  /**
   * B1 - Create a new listing (authenticated)
   * POST /listings
   * Header: Authorization: Bearer <token>
   * Body: { title, description?, category, condition, estimatedValue, cityId, photos?, attributes? }
   */
  @UseGuards(JwtAuthGuard)
  @Post()
  async createListing(@Request() req: any, @Body() body: CreateListingDto) {
    const userId = req.user?.sub;
    if (!userId) {
      throw new BadRequestException('User identification missing from token');
    }

    return this.listingsService.createListing(userId, {
      ...body,
      estimatedValue: body.estimatedValue ?? 0,
    });
  }

  /**
   * B3 - Change listing status (owner only)
   * PATCH /listings/:id/status
   */
  @UseGuards(JwtAuthGuard)
  @Patch(':id/status')
  async changeStatus(
    @Request() req: any,
    @Param('id', ParseUUIDPipe) listingId: string,
    @Body('status') status: ListingStatus,
  ) {
    const userId = req.user?.sub;
    if (!userId) {
      throw new BadRequestException('User identification missing from token');
    }

    if (!Object.values(ListingStatus).includes(status)) {
      throw new BadRequestException('Invalid status');
    }

    return this.listingsService.changeListingStatus(listingId, userId, status);
  }

  /**
   * B3 - Update listing (owner only)
   * PATCH /listings/:id
   */
  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async updateListing(
    @Request() req: any,
    @Param('id', ParseUUIDPipe) listingId: string,
    @Body() body: UpdateListingDto,
  ) {
    const userId = req.user?.sub;
    if (!userId) {
      throw new BadRequestException('User identification missing from token');
    }

    return this.listingsService.updateListing(listingId, userId, body);
  }

  /**
   * B3 - Delete listing (owner only)
   * DELETE /listings/:id
   */
  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  async deleteListing(@Request() req: any, @Param('id', ParseUUIDPipe) listingId: string) {
    const userId = req.user?.sub;
    if (!userId) {
      throw new BadRequestException('User identification missing from token');
    }

    return this.listingsService.deleteListing(listingId, userId);
  }
}
