import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Offer } from '../offers/offer.entity';
import { User } from '../users/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification.entity';
import { ExternalChatService } from './external-chat.service';
import { ContentModerationService } from '../common/content-moderation.service';

/**
 * Feature 3 - Real-Time Messaging backed by an External Third-Party Chat Service
 * (Firebase RTDB / Cloud Firestore / Supabase / Pusher Channels)
 * ZERO chat messages are stored in the primary PostgreSQL database!
 */
@Injectable()
export class MessagesService {
  constructor(
    @InjectRepository(Offer) private offerRepo: Repository<Offer>,
    @InjectRepository(User) private userRepo: Repository<User>,
    private notificationsService: NotificationsService,
    private externalChatService: ExternalChatService,
    @Optional() private moderationService?: ContentModerationService,
    @Optional() private dataSource?: DataSource,
  ) {}

  getExternalChatConfig() {
    return this.externalChatService.getProviderInfo();
  }

  async verifyParticipant(offerId: string, userId: string): Promise<Offer> {
    const offer = await this.offerRepo.findOne({
      where: { id: offerId },
      relations: { initiator: true, responder: true },
    });
    if (!offer) {
      throw new NotFoundException('Offre introuvable');
    }
    const isParticipant =
      offer.initiator?.id === userId || offer.responder?.id === userId;
    if (!isParticipant) {
      throw new ForbiddenException('Vous ne participez pas à cette offre');
    }
    return offer;
  }

  /**
   * Publishes message to external chat service (Firebase/Supabase/Pusher)
   * WITHOUT storing message rows in primary PostgreSQL DB.
   */
  async createMessage(
    offerId: string,
    senderId: string,
    content: string,
  ): Promise<any> {
    const offer = await this.verifyParticipant(offerId, senderId);
    const partnerId =
      offer.initiator?.id === senderId
        ? offer.responder?.id
        : offer.initiator?.id;
    if (this.dataSource && partnerId) {
      try {
        const blockRows = await this.dataSource.query(
          `SELECT 1 FROM user_blocks
           WHERE (blocker_id = $1 AND blocked_id = $2)
              OR (blocker_id = $2 AND blocked_id = $1)
           LIMIT 1`,
          [senderId, partnerId],
        );
        if (blockRows && blockRows.length > 0) {
          throw new ForbiddenException(
            'Envoi refusé : un blocage est actif sur cette conversation.',
          );
        }
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
      }
    }

    if (!content || content.trim().length === 0) {
      throw new BadRequestException('Le message ne peut pas être vide');
    }

    if (this.moderationService) {
      await this.moderationService.assertContentSafe({
        message: content.trim(),
        context: 'offer',
      });
    }

    const sender =
      offer.initiator?.id === senderId
        ? offer.initiator
        : offer.responder?.id === senderId
          ? offer.responder
          : await this.userRepo.findOne({ where: { id: senderId } });

    const senderName = sender?.displayName || 'Membre Trocly';

    const extMsg = await this.externalChatService.sendMessage({
      offerId,
      senderId,
      senderName,
      content: content.trim(),
    });

    // Touch offer updatedAt metadata (no message text stored in PostgreSQL)
    await this.offerRepo
      .update(offerId, { updatedAt: new Date() as any })
      .catch(() => {});

    // Notify recipient via FCM / in-app notification
    const recipientId =
      offer.initiator?.id === senderId ? offer.responder?.id : offer.initiator?.id;
    if (recipientId) {
      this.notificationsService
        .notifyUser(
          recipientId,
          NotificationType.NEW_MESSAGE,
          `Nouveau message de ${senderName}`,
          content.trim().slice(0, 120),
          { offerId, route: `/chat/${offerId}` },
        )
        .catch(() => {});
    }

    return {
      id: extMsg.id,
      offerId,
      senderId,
      senderName,
      sender: { id: senderId, displayName: senderName },
      content: extMsg.content,
      createdAt: extMsg.createdAt,
      readAt: extMsg.readAt,
      provider: extMsg.provider,
    };
  }

  async getOfferMessages(
    offerId: string,
    userId?: string,
    _page = 1,
    limit = 50,
  ): Promise<any[]> {
    if (userId) {
      await this.verifyParticipant(offerId, userId);
    }
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const list = await this.externalChatService.getMessages(offerId, safeLimit);
    return list.map((m) => ({
      id: m.id,
      offerId: m.offerId,
      senderId: m.senderId,
      senderName: m.senderName,
      sender: { id: m.senderId, displayName: m.senderName },
      content: m.content,
      createdAt: m.createdAt,
      readAt: m.readAt,
      provider: m.provider,
    }));
  }

  async getUnreadMessages(userId: string): Promise<any[]> {
    const offers = await this.offerRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      take: 30,
    });
    const unread: any[] = [];
    for (const o of offers) {
      const msgs = await this.externalChatService.getMessages(o.id, 30);
      for (const m of msgs) {
        if (m.senderId !== userId && !m.readAt) {
          unread.push(m);
        }
      }
    }
    return unread;
  }

  async markOfferMessagesAsRead(offerId: string, userId: string): Promise<number> {
    await this.verifyParticipant(offerId, userId);
    return this.externalChatService.markRoomRead(offerId, userId);
  }

  async getUnreadCount(userId: string): Promise<number> {
    const offers = await this.offerRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      select: { id: true },
      take: 40,
    });
    return offers.reduce(
      (sum, o) => sum + this.externalChatService.getUnreadRoomCount(o.id, userId),
      0,
    );
  }

  async getRecentConversations(userId: string, limit = 30): Promise<any[]> {
    const offers = await this.offerRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      relations: {
        initiator: true,
        responder: true,
        items: { listing: { user: true } },
      },
      order: { updatedAt: 'DESC' },
      take: limit,
    });

    const result: any[] = [];
    for (const offer of offers) {
      const validItems = (offer.items || []).filter((i) => !!i.listing);
      const hasInitiatorItem = validItems.some(
        (i) => i.listing?.user?.id === offer.initiator?.id,
      );
      const hasResponderItem = validItems.some(
        (i) => i.listing?.user?.id === offer.responder?.id,
      );
      if (
        ['pending', 'countered', 'accepted'].includes(offer.status) &&
        (validItems.length < 2 || !hasInitiatorItem || !hasResponderItem)
      ) {
        offer.status = 'cancelled' as any;
        await this.offerRepo.save(offer);
      }

      const lastMsg = this.externalChatService.getLastRoomMessage(offer.id);
      const unreadCount = this.externalChatService.getUnreadRoomCount(
        offer.id,
        userId,
      );
      const otherUser =
        offer.initiator?.id === userId ? offer.responder : offer.initiator;
      const summaryTitles = validItems
        .map((i) => i.listing?.title)
        .filter(Boolean);

      result.push({
        offerId: offer.id,
        status: offer.status,
        soulte: offer.soulte ? Number(offer.soulte) : 0,
        isResponder: offer.responder?.id === userId,
        chatProvider: this.externalChatService.getProviderInfo().provider,
        otherUser: otherUser
          ? {
              id: otherUser.id,
              displayName: otherUser.displayName || 'Membre Trocly',
              phone: otherUser.whatsappNumber,
            }
          : { id: '', displayName: 'Membre Trocly' },
        itemSummary:
          summaryTitles.length >= 2
            ? summaryTitles.join(' ⇄ ')
            : offer.status === 'cancelled'
              ? 'Annonce supprimée · Échange annulé'
              : summaryTitles.join(' ⇄ '),
        lastMessage:
          lastMsg?.content ||
          offer.message ||
          "Nouvelle proposition d'échange",
        lastMessageAt: lastMsg?.createdAt || offer.updatedAt || offer.createdAt,
        unreadCount,
      });
    }

    result.sort(
      (a, b) =>
        new Date(b.lastMessageAt).getTime() -
        new Date(a.lastMessageAt).getTime(),
    );
    return result;
  }

  async deleteMessage(
    messageId: string,
    userId: string,
  ): Promise<{ message: string }> {
    const ok = await this.externalChatService.deleteMessage('', messageId, userId);
    if (!ok) {
      throw new ForbiddenException(
        'Vous ne pouvez supprimer que vos propres messages',
      );
    }
    return { message: 'Message supprimé du service externe' };
  }
}
