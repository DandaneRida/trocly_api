import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not, Repository } from 'typeorm';
import { Offer } from '../offers/offer.entity';
import { User } from '../users/user.entity';
import { Message } from './message.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification.entity';
import { ExternalChatService } from './external-chat.service';
import { ContentModerationService } from '../common/content-moderation.service';

/**
 * Real-Time Messaging with durable PostgreSQL persistence (`messages` table)
 * plus Socket.IO delivery and optional external chat mirror.
 */
@Injectable()
export class MessagesService {
  constructor(
    @InjectRepository(Offer) private offerRepo: Repository<Offer>,
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Message) private messageRepo: Repository<Message>,
    private notificationsService: NotificationsService,
    private externalChatService: ExternalChatService,
    @Optional() private moderationService?: ContentModerationService,
    @Optional() private dataSource?: DataSource,
  ) {}

  getExternalChatConfig() {
    return {
      ...this.externalChatService.getProviderInfo(),
      primaryDbStorage: true,
      storageEngine: 'postgresql+socketio',
    };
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
   * Persists a chat message durably in PostgreSQL `messages` table and notifies the recipient.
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

    const trimmed = (content || '').trim();
    if (!trimmed) {
      throw new BadRequestException('Le message ne peut pas être vide');
    }
    if (trimmed.length > 2000) {
      throw new BadRequestException('Le message est trop long (2000 caractères max).');
    }

    if (this.moderationService) {
      await this.moderationService.assertContentSafe({
        message: trimmed,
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

    const entity = this.messageRepo.create({
      offer: { id: offerId } as any,
      sender: { id: senderId } as any,
      content: trimmed,
      readAt: null as any,
    });
    const saved = await this.messageRepo.save(entity);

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
          trimmed.slice(0, 120),
          { offerId, route: `/chat/${offerId}` },
        )
        .catch(() => {});
    }

    return {
      id: saved.id,
      offerId,
      senderId,
      senderName,
      sender: { id: senderId, displayName: senderName },
      content: saved.content,
      createdAt: saved.createdAt,
      readAt: saved.readAt || null,
      provider: 'postgresql',
    };
  }

  async getOfferMessages(
    offerId: string,
    userId?: string,
    page = 1,
    limit = 50,
  ): Promise<any[]> {
    if (userId) {
      await this.verifyParticipant(offerId, userId);
    }
    const safePage = Math.max(1, page || 1);
    const safeLimit = Math.min(Math.max(limit || 50, 1), 100);
    const list = await this.messageRepo.find({
      where: { offer: { id: offerId } },
      relations: { sender: true },
      order: { createdAt: 'ASC' },
      skip: (safePage - 1) * safeLimit,
      take: safeLimit,
    });
    return list.map((m) => ({
      id: m.id,
      offerId,
      senderId: m.sender?.id || '',
      senderName: m.sender?.displayName || 'Membre Trocly',
      sender: {
        id: m.sender?.id || '',
        displayName: m.sender?.displayName || 'Membre Trocly',
      },
      content: m.content,
      createdAt: m.createdAt,
      readAt: m.readAt || null,
      provider: 'postgresql',
    }));
  }

  async getUnreadMessages(userId: string): Promise<any[]> {
    const offers = await this.offerRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      select: { id: true },
      take: 50,
    });
    if (offers.length === 0) return [];
    const offerIds = offers.map((o) => o.id);
    const unread = await this.messageRepo.find({
      where: {
        offer: { id: In(offerIds) },
        sender: { id: Not(userId) },
        readAt: IsNull(),
      },
      relations: { sender: true, offer: true },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    return unread.map((m) => ({
      id: m.id,
      offerId: m.offer?.id || '',
      senderId: m.sender?.id || '',
      senderName: m.sender?.displayName || 'Membre Trocly',
      content: m.content,
      createdAt: m.createdAt,
      readAt: null,
    }));
  }

  async markOfferMessagesAsRead(offerId: string, userId: string): Promise<number> {
    await this.verifyParticipant(offerId, userId);
    const res = await this.messageRepo
      .createQueryBuilder()
      .update(Message)
      .set({ readAt: new Date() })
      .where('offer_id = :offerId AND sender_id <> :userId AND read_at IS NULL', {
        offerId,
        userId,
      })
      .execute();
    return res.affected || 0;
  }

  async getUnreadCount(userId: string): Promise<number> {
    const offers = await this.offerRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      select: { id: true },
      take: 100,
    });
    if (offers.length === 0) return 0;
    const offerIds = offers.map((o) => o.id);
    return this.messageRepo.count({
      where: {
        offer: { id: In(offerIds) },
        sender: { id: Not(userId) },
        readAt: IsNull(),
      },
    });
  }

  async getRecentConversations(userId: string, limit = 30): Promise<any[]> {
    const safeLimit = Math.min(Math.max(limit || 30, 1), 100);
    const offers = await this.offerRepo.find({
      where: [{ initiator: { id: userId } }, { responder: { id: userId } }],
      relations: {
        initiator: true,
        responder: true,
        items: { listing: { user: true } },
      },
      order: { updatedAt: 'DESC' },
      take: safeLimit,
    });

    if (offers.length === 0) return [];
    const offerIds = offers.map((o) => o.id);

    // Aggregate latest message and unread counts in 2 batched queries (zero N+1)
    const unreadRows: Array<{ offer_id: string; cnt: string }> = this.dataSource
      ? await this.dataSource
          .query(
            `SELECT offer_id, COUNT(*)::text AS cnt
             FROM messages
             WHERE offer_id = ANY($1::uuid[])
               AND sender_id <> $2
               AND read_at IS NULL
             GROUP BY offer_id`,
            [offerIds, userId],
          )
          .catch(() => [])
      : [];
    const unreadMap = new Map<string, number>();
    for (const r of unreadRows) {
      unreadMap.set(r.offer_id, parseInt(r.cnt, 10) || 0);
    }

    const lastMsgRows: Array<{
      offer_id: string;
      content: string;
      created_at: Date;
    }> = this.dataSource
      ? await this.dataSource
          .query(
            `SELECT DISTINCT ON (offer_id) offer_id, content, created_at
             FROM messages
             WHERE offer_id = ANY($1::uuid[])
             ORDER BY offer_id, created_at DESC`,
            [offerIds],
          )
          .catch(() => [])
      : [];
    const lastMsgMap = new Map<string, { content: string; createdAt: Date }>();
    for (const r of lastMsgRows) {
      lastMsgMap.set(r.offer_id, {
        content: r.content,
        createdAt: r.created_at,
      });
    }

    const result: any[] = [];
    for (const offer of offers) {
      const validItems = (offer.items || []).filter((i) => !!i.listing);
      const lastMsg = lastMsgMap.get(offer.id);
      const unreadCount = unreadMap.get(offer.id) || 0;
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
        chatProvider: 'postgresql',
        otherUser: otherUser
          ? {
              id: otherUser.id,
              displayName: otherUser.displayName || 'Membre Trocly',
              photo: otherUser.photo || null,
            }
          : { id: '', displayName: 'Membre Trocly', photo: null },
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
    const existing = await this.messageRepo.findOne({
      where: { id: messageId },
      relations: { sender: true },
    });
    if (!existing) {
      throw new NotFoundException('Message introuvable');
    }
    if (existing.sender?.id !== userId) {
      throw new ForbiddenException(
        'Vous ne pouvez supprimer que vos propres messages',
      );
    }
    await this.messageRepo.remove(existing);
    return { message: 'Message supprimé' };
  }
}
