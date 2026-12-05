import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  ParseUUIDPipe,
  Query,
  Body,
  UseGuards,
  Request,
} from '@nestjs/common';
import { MessagesService } from './messages.service';
import { ChatGateway } from './chat.gateway';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('messages')
@UseGuards(JwtAuthGuard)
export class MessagesController {
  constructor(
    private messagesService: MessagesService,
    private chatGateway: ChatGateway,
  ) {}

  /**
   * Feature 3 - Return active external real-time chat provider configuration
   * GET /messages/config
   */
  @Get('config')
  getExternalChatConfig() {
    return this.messagesService.getExternalChatConfig();
  }

  @Get('offer/:offerId')
  async getOfferMessages(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Request() req: any,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.messagesService.getOfferMessages(
      offerId,
      req.user.sub,
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 50,
    );
  }

  @Post('offer/:offerId')
  async sendMessage(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() body: { content: string },
    @Request() req: any,
  ) {
    const offer = await this.messagesService.verifyParticipant(
      offerId,
      req.user.sub,
    );
    const created = await this.messagesService.createMessage(
      offerId,
      req.user.sub,
      body.content,
    );
    const senderId = created.sender?.id || req.user.sub;
    const recipientId =
      offer?.initiator?.id === senderId
        ? offer?.responder?.id
        : offer?.initiator?.id;
    this.chatGateway.emitNewMessage({
      id: created.id,
      offerId,
      senderId,
      senderName: created.sender?.displayName || 'Membre',
      content: created.content,
      createdAt: created.createdAt,
      recipientId,
    });
    return created;
  }

  @Patch('offer/:offerId/read')
  async markOfferRead(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Request() req: any,
  ) {
    const marked = await this.messagesService.markOfferMessagesAsRead(
      offerId,
      req.user.sub,
    );
    return { marked };
  }

  @Get('unread')
  async getUnreadMessages(@Request() req: any) {
    return this.messagesService.getUnreadMessages(req.user.sub);
  }

  @Get('unread/count')
  async getUnreadCount(@Request() req: any) {
    const count = await this.messagesService.getUnreadCount(req.user.sub);
    return { unreadCount: count };
  }

  @Get('conversations')
  async getRecentConversations(
    @Request() req: any,
    @Query('limit') limit?: string,
  ) {
    return this.messagesService.getRecentConversations(
      req.user.sub,
      limit ? parseInt(limit, 10) : 30,
    );
  }

  @Delete(':id')
  async deleteMessage(
    @Param('id', ParseUUIDPipe) messageId: string,
    @Request() req: any,
  ) {
    return this.messagesService.deleteMessage(messageId, req.user.sub);
  }
}
