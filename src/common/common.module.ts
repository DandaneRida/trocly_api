import { Global, Module } from '@nestjs/common';
import { ContentModerationService } from './content-moderation.service';
import { TranslationService } from './translation.service';
import { RedisService } from './redis.service';

/**
 * Global shared module ensuring single instances of ContentModerationService,
 * TranslationService, and optional RedisService across all feature modules.
 */
@Global()
@Module({
  providers: [ContentModerationService, TranslationService, RedisService],
  exports: [ContentModerationService, TranslationService, RedisService],
})
export class CommonModule {}
