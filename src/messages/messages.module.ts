import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Message } from './message.entity';
import { MessagesService } from './messages.service';
import { ExternalChatService } from './external-chat.service';
import { MessagesController } from './messages.controller';
import { ChatGateway } from './chat.gateway';
import { Offer } from '../offers/offer.entity';
import { User } from '../users/user.entity';
import { AuthModule } from '../auth/auth.module';
import { ContentModerationService } from '../common/content-moderation.service';

@Module({
  imports: [TypeOrmModule.forFeature([Message, Offer, User]), AuthModule],
  providers: [
    MessagesService,
    ExternalChatService,
    ChatGateway,
    ContentModerationService,
  ],
  controllers: [MessagesController],
  exports: [MessagesService, ExternalChatService, ChatGateway],
})
export class MessagesModule {}
