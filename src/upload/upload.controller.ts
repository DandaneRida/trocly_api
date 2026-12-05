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
  Query,
  Request,
} from '@nestjs/common';
import { FilesInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { UploadService } from './upload.service';
import { ContentModerationService } from '../common/content-moderation.service';

@Controller('upload')
export class UploadController {
  constructor(
    private uploadService: UploadService,
    private moderationService: ContentModerationService,
  ) {}

  /**
   * Upload single product image (validated by Gemini Vision AI moderation BEFORE storing!)
   * POST /upload/image?userId=xxx
   * Body: FormData with 'file' field
   */
  @Post('image')
  @UseInterceptors(FileInterceptor('file'))
  async uploadImage(
    @UploadedFile() file: Express.Multer.File,
    @Query('userId') userId?: string,
    @Request() req?: any,
  ) {
    const effectiveUserId = userId || req?.user?.sub || 'user_default';
    if (!file) {
      throw new BadRequestException('No file provided');
    }

    // Analyze image with Gemini 2.5 Flash Vision before saving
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
   * Upload multiple images for listing (each image validated by Gemini Vision!)
   * POST /upload/listing/:listingId?userId=xxx
   * Body: FormData with multiple 'images' fields
   */
  @Post('listing/:listingId')
  @UseInterceptors(FilesInterceptor('images', 10))
  async uploadListingImages(
    @UploadedFiles() files: Express.Multer.File[],
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Query('userId') userId?: string,
    @Request() req?: any,
  ) {
    const effectiveUserId = userId || req?.user?.sub || 'user_default';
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
   * Delete uploaded image
   * DELETE /upload/:filepath
   */
  @Delete(':filepath')
  async deleteImage(
    @Param('filepath') filepath: string,
  ) {
    await this.uploadService.deleteImage(
      decodeURIComponent(filepath),
    );

    return {
      success: true,
      message: 'Image deleted',
    };
  }

  /**
   * Delete all images for a listing
   * DELETE /upload/listing/:listingId
   */
  @Delete('listing/:listingId')
  async deleteListingImages(
    @Param('listingId', ParseUUIDPipe) listingId: string,
  ) {
    await this.uploadService.deleteListingImages(listingId);

    return {
      success: true,
      message: 'All listing images deleted',
    };
  }
}
