import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Server, Socket } from 'socket.io';
import { MessagesService } from './messages.service';
import { getJwtSecret, sanitizeMeetingForUser } from '../common/security.util';

const wsAllowedOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

/**
 * C4 - Real-time chat via Socket.IO with JWT handshake authentication
 */
@WebSocketGateway({
  cors: {
    origin:
      wsAllowedOrigins.length > 0
        ? wsAllowedOrigins
        : process.env.NODE_ENV === 'production'
          ? false
          : true,
    credentials:
      wsAllowedOrigins.length > 0 || process.env.NODE_ENV !== 'production',
  },
})
@Injectable()
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private connectedUsers: Map<string, string> = new Map();
  private typingUsers: Map<string, Set<string>> = new Map();

  constructor(
    private messagesService: MessagesService,
    private jwtService: JwtService,
  ) {}

  private extractToken(client: Socket): string | null {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken.trim()) {
      return authToken.replace(/^Bearer\s+/i, '');
    }
    const headerAuth = client.handshake.headers?.authorization;
    if (typeof headerAuth === 'string' && headerAuth.startsWith('Bearer ')) {
      return headerAuth.slice(7).trim();
    }
    return null;
  }

  handleConnection(client: Socket) {
    const token = this.extractToken(client);
    if (!token) {
      client.emit('error', { message: 'Authentication token required' });
      client.disconnect(true);
      return;
    }

    try {
      const payload = this.jwtService.verify(token, {
        secret: getJwtSecret(),
        ignoreExpiration: false,
      });
      if (!payload?.sub || payload.pendingProfile) {
        client.disconnect(true);
        return;
      }
      client.data.userId = payload.sub;
      this.connectedUsers.set(payload.sub, client.id);
      client.join(`user-${payload.sub}`);
    } catch {
      client.emit('error', { message: 'Invalid or expired JWT token' });
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    const userId = client.data?.userId;
    if (userId) {
      if (this.connectedUsers.get(userId) === client.id) {
        this.connectedUsers.delete(userId);
      }
      for (const [roomId, typing] of this.typingUsers.entries()) {
        if (typing.delete(userId)) {
          this.server?.to(roomId).emit('users-typing', {
            typingUsers: Array.from(typing),
            timestamp: new Date(),
          });
          if (typing.size === 0) {
            this.typingUsers.delete(roomId);
          }
        }
      }
    }
  }

  @SubscribeMessage('join-offer')
  async handleJoinOffer(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { offerId: string },
  ): Promise<void> {
    const userId = client.data?.userId;
    if (!userId || !data?.offerId) {
      client.emit('error', { message: 'Unauthorized or missing offerId' });
      return;
    }

    try {
      await this.messagesService.verifyParticipant(data.offerId, userId);
      const roomId = `offer-${data.offerId}`;
      client.join(roomId);

      this.server.to(roomId).emit('user-joined', {
        userId,
        timestamp: new Date(),
      });

      const messages = await this.messagesService.getOfferMessages(
        data.offerId,
        userId,
      );
      client.emit('chat-history', messages);
    } catch (error: any) {
      client.emit('error', {
        message: error?.message || 'Unable to join offer chat',
      });
    }
  }

  @SubscribeMessage('send-message')
  async handleSendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { offerId: string; content: string },
  ): Promise<void> {
    const userId = client.data?.userId;
    if (!userId || !data?.offerId) {
      client.emit('error', { message: 'Unauthorized or missing offerId' });
      return;
    }

    const roomId = `offer-${data.offerId}`;
    if (!data.content || data.content.trim().length === 0) {
      client.emit('error', { message: 'Message cannot be empty' });
      return;
    }

    try {
      const offer = await this.messagesService.verifyParticipant(
        data.offerId,
        userId,
      );
      const message = await this.messagesService.createMessage(
        data.offerId,
        userId,
        data.content,
      );

      const senderId = message.sender?.id || userId;
      const senderName = message.sender?.displayName || 'Membre';
      const recipientId =
        offer?.initiator?.id === senderId
          ? offer?.responder?.id
          : offer?.initiator?.id;

      this.emitNewMessage({
        id: message.id,
        offerId: data.offerId,
        senderId,
        senderName,
        content: message.content,
        createdAt: message.createdAt,
        recipientId,
      });

      this.clearTypingIndicator(roomId, userId);
    } catch (error: any) {
      client.emit('error', {
        message: error?.message || 'Failed to send message',
      });
    }
  }

  /**
   * Broadcast a newly created message to the offer room AND emit a personal
   * 'new-message-alert' event to the recipient (never to the sender).
   */
  emitNewMessage(payload: {
    id: string;
    offerId: string;
    senderId: string;
    senderName: string;
    content: string;
    createdAt: Date | string;
    recipientId?: string | null;
  }) {
    if (!this.server) return;
    const wire = {
      id: payload.id,
      offerId: payload.offerId,
      senderId: payload.senderId,
      senderName: payload.senderName,
      content: payload.content,
      createdAt: payload.createdAt,
      timestamp: payload.createdAt,
    };
    this.server.to(`offer-${payload.offerId}`).emit('message', wire);
    if (payload.recipientId && payload.recipientId !== payload.senderId) {
      this.server.to(`user-${payload.recipientId}`).emit('new-message-alert', wire);
    }
  }

  /**
   * Broadcast a real-time QR meeting state change (proposed / accepted / cancelled / scanned / completed / expired)
   * to both the offer room and each participant's personal room.
   */
  emitMeetingUpdated(payload: {
    action: 'proposed' | 'accepted' | 'cancelled' | 'scanned' | 'completed' | 'expired';
    offerId: string;
    actorId?: string;
    meeting: any;
    participantIds?: Array<string | undefined | null>;
  }) {
    if (!this.server) return;
    const uniqueUsers = new Set(
      (payload.participantIds || []).filter((id): id is string => Boolean(id)),
    );
    const timestamp = new Date().toISOString();

    if (uniqueUsers.size > 0) {
      // Emit tailored payload per participant so each user receives ONLY their own QR payload and avoids duplicate room+user toasts
      for (const uid of uniqueUsers) {
        this.server.to(`user-${uid}`).emit('meeting-updated', {
          action: payload.action,
          offerId: payload.offerId,
          actorId: payload.actorId || '',
          meeting: sanitizeMeetingForUser(payload.meeting, uid),
          timestamp,
        });
      }
      return;
    }

    if (payload.offerId) {
      this.server.to(`offer-${payload.offerId}`).emit('meeting-updated', {
        action: payload.action,
        offerId: payload.offerId,
        actorId: payload.actorId || '',
        meeting: sanitizeMeetingForUser(payload.meeting, null),
        timestamp,
      });
    }
  }

  /**
   * Broadcast a real-time 3-Way Barter Cycle event (proposed / accepted / rejected / message / completed)
   * to all 3 participants' personal rooms.
   */
  emitCycleUpdated(payload: {
    action:
      | 'proposed'
      | 'accepted'
      | 'rejected'
      | 'message'
      | 'qr_scanned'
      | 'completed';
    cycleId: string;
    actorId?: string;
    actorName?: string;
    cycle: any;
    participantIds: Array<string | undefined | null>;
  }) {
    if (!this.server) return;
    const wire = {
      action: payload.action,
      cycleId: payload.cycleId,
      actorId: payload.actorId || '',
      actorName: payload.actorName || 'Membre',
      cycle: payload.cycle,
      timestamp: new Date().toISOString(),
    };
    const uniqueUsers = new Set(
      (payload.participantIds || []).filter((id): id is string => Boolean(id)),
    );
    for (const uid of uniqueUsers) {
      this.server.to(`user-${uid}`).emit('cycle-updated', wire);
    }
  }

  @SubscribeMessage('typing')
  handleTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { offerId: string; isTyping: boolean },
  ): void {
    const userId = client.data?.userId;
    if (!userId || !data?.offerId) return;

    const roomId = `offer-${data.offerId}`;
    // Only allow typing notifications from sockets that passed join-offer authorization
    if (!client.rooms.has(roomId)) return;

    if (!this.typingUsers.has(roomId)) {
      this.typingUsers.set(roomId, new Set());
    }
    const typing = this.typingUsers.get(roomId)!;

    if (data.isTyping) {
      typing.add(userId);
    } else {
      typing.delete(userId);
      if (typing.size === 0) {
        this.typingUsers.delete(roomId);
      }
    }

    this.server.to(roomId).emit('users-typing', {
      typingUsers: Array.from(typing),
      timestamp: new Date(),
    });
  }

  @SubscribeMessage('mark-read')
  async handleMarkRead(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { offerId: string },
  ): Promise<void> {
    const userId = client.data?.userId;
    if (!userId || !data?.offerId) return;

    try {
      await this.messagesService.markOfferMessagesAsRead(data.offerId, userId);
      const roomId = `offer-${data.offerId}`;
      this.server.to(roomId).emit('messages-read', {
        userId,
        timestamp: new Date(),
      });
    } catch (error: any) {
      client.emit('error', {
        message: error?.message || 'Failed to mark messages as read',
      });
    }
  }

  @SubscribeMessage('leave-offer')
  handleLeaveOffer(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { offerId: string },
  ): void {
    const userId = client.data?.userId;
    if (!userId || !data?.offerId) return;

    const roomId = `offer-${data.offerId}`;
    if (!client.rooms.has(roomId)) return;

    client.leave(roomId);
    this.clearTypingIndicator(roomId, userId);

    this.server.to(roomId).emit('user-left', {
      userId,
      timestamp: new Date(),
    });
  }

  private clearTypingIndicator(roomId: string, userId: string): void {
    const typing = this.typingUsers.get(roomId);
    if (typing && typing.delete(userId)) {
      this.server.to(roomId).emit('users-typing', {
        typingUsers: Array.from(typing),
        timestamp: new Date(),
      });
    }
  }

  notifyUser(userId: string, event: string, data: any): void {
    const socketId = this.connectedUsers.get(userId);
    if (socketId) {
      this.server.to(socketId).emit(event, data);
    }
  }
}
