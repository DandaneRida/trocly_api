import {
  Controller,
  Post,
  Delete,
  Param,
  ParseUUIDPipe,
  UseInterceptors,
  UploadedFiles,
  UploadedFile,
  BadRequestException,
  ForbiddenException,
  UseGuards,
  Request,
} from '@nestjs/common';
import { FilesInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { UploadService } from './upload.service';
import { ContentModerationService } from '../common/content-moderation.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit } from '../common/guards/rate-limit.guard';

@Controller('upload')
@UseGuards(JwtAuthGuard)
export class UploadController {
  constructor(
    private uploadService: UploadService,
    private moderationService: ContentModerationService,
  ) {}

  /**
   * Upload single product image (authenticated, validated by Gemini Vision AI moderation BEFORE storing)
   * POST /upload/image
   * Body: FormData with 'file' field
   */
  @Post('image')
  @RateLimit(20, 60_000)
  @UseInterceptors(FileInterceptor('file'))
  async uploadImage(
    @UploadedFile() file: Express.Multer.File,
    @Request() req: any,
  ) {
    const effectiveUserId = req?.user?.sub;
    if (!effectiveUserId) {
      throw new ForbiddenException('Utilisateur non authentifié');
    }
    if (!file) {
      throw new BadRequestException('No file provided');
    }

    // Analyze image with Gemini Vision before saving
    await this.moderationService.assertImageSafe(
      file.buffer,
      file.mimetype,
      file.originalname,
    );

    const result = await this.uploadService.uploadProductImage(
      file,
      effectiveUserId,
    );

    return {
      success: true,
      data: result,
    };
  }

  /**
   * Upload multiple images for listing (authenticated, each image validated by Gemini Vision)
   * POST /upload/listing/:listingId
   * Body: FormData with multiple 'images' fields
   */
  @Post('listing/:listingId')
  @RateLimit(10, 60_000)
  @UseInterceptors(FilesInterceptor('images', 6))
  async uploadListingImages(
    @UploadedFiles() files: Express.Multer.File[],
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Request() req: any,
  ) {
    const effectiveUserId = req?.user?.sub;
    if (!effectiveUserId) {
      throw new ForbiddenException('Utilisateur non authentifié');
    }
    if (!files || files.length === 0) {
      throw new BadRequestException('At least one image required');
    }

    for (const f of files) {
      await this.moderationService.assertImageSafe(
        f.buffer,
        f.mimetype,
        f.originalname,
      );
    }

    const result = await this.uploadService.uploadListingImages(
      files,
      effectiveUserId,
      listingId,
    );

    return {
      success: true,
      data: result,
    };
  }

  /**
   * Delete uploaded image (owner or admin only, strict path containment)
   * DELETE /upload/:filepath
   */
  @Delete(':filepath')
  async deleteImage(
    @Param('filepath') filepath: string,
    @Request() req: any,
  ) {
    const userId = req?.user?.sub;
    const isAdmin =
      req?.user?.role === 'admin' || req?.user?.role === 'super_admin';
    await this.uploadService.deleteImage(
      decodeURIComponent(filepath),
      userId,
      isAdmin,
    );

    return {
      success: true,
      message: 'Image deleted',
    };
  }

  /**
   * Delete all images for a listing (owner or admin only)
   * DELETE /upload/listing/:listingId
   */
  @Delete('listing/:listingId')
  async deleteListingImages(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Request() req: any,
  ) {
    const userId = req?.user?.sub;
    await this.uploadService.deleteListingImages(listingId, userId);

    return {
      success: true,
      message: 'All listing images deleted',
    };
  }
}
