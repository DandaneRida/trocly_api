import { jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { UploadService } from '../upload/upload.service';
import {
  assertSafeRemoteUrl,
  isPrivateOrReservedIp,
  resolveSafePathUnder,
  sanitizeListingForPublic,
  sanitizeMeetingForUser,
} from './security.util';

describe('Stage 1 Security Hardening (P0)', () => {
  describe('OTP Hardening & Legacy Takeover Prevention', () => {
    const store = new Map<string, any>();
    const mockCache = {
      set: jest.fn(async (k: string, v: any) => {
        store.set(k, v);
      }),
      get: jest.fn(async (k: string) => store.get(k)),
      del: jest.fn(async (k: string) => {
        store.delete(k);
      }),
    } as any;
    const mockJwt = { sign: jest.fn(() => 'signed-token') } as any;
    const mockUsers = {
      findByWhatsapp: jest.fn(async () => null),
      findByEmail: jest.fn(async () => null),
      findByEmailWithPassword: jest.fn(async () => null),
      create: jest.fn(async (u: any) => u),
      save: jest.fn(async (u: any) => u),
    } as any;
    const mockRefreshRepo = {
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => v),
      createQueryBuilder: jest.fn(() => ({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn(async () => ({})),
      })),
    } as any;

    let auth: AuthService;

    beforeEach(() => {
      store.clear();
      jest.clearAllMocks();
      auth = new AuthService(mockJwt, mockUsers, mockCache, mockRefreshRepo);
    });

    it('rejects hardcoded 123456 OTP bypass and locks after 5 failed attempts', async () => {
      await auth.sendOtp('0612345678');
      expect(store.has('otp_212612345678')).toBe(true);
      expect(store.has('otp_0612345678')).toBe(false); // single canonical key prevents replay

      await expect(auth.verifyOtp('0612345678', '123456')).rejects.toThrow(
        UnauthorizedException,
      );

      for (let i = 0; i < 4; i++) {
        await expect(auth.verifyOtp('0612345678', '000000')).rejects.toThrow(
          UnauthorizedException,
        );
      }
      // 6th attempt triggers lockout and invalidates stored OTP
      const realOtp = store.get('otp_212612345678');
      await expect(auth.verifyOtp('0612345678', realOtp)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(store.has('otp_212612345678')).toBe(false);
    });

    it('blocks legacy phone-only account takeover via POST /auth/register', async () => {
      mockUsers.findByWhatsapp.mockResolvedValueOnce({
        id: 'victim-1',
        whatsappNumber: '+212612345678',
        whatsappVerified: true,
        email: null,
      });

      await expect(
        auth.register({
          email: 'attacker@evil.test',
          password: 'Password123!',
          displayName: 'Attacker',
          phoneNumber: '0612345678',
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('PII Sanitization & QR Isolation', () => {
    it('strips passwordHash, email, whatsappNumber, role from public listings', () => {
      const sanitized = sanitizeListingForPublic({
        id: 'l1',
        title: 'Vélo VTT',
        user: {
          id: 'u1',
          displayName: 'Yassine',
          email: 'yassine@secret.ma',
          whatsappNumber: '+212600000000',
          passwordHash: 'salt:deadbeef',
          role: 'admin',
          isActive: true,
          whatsappVerified: true,
          photo: null,
        },
      });
      expect(sanitized.user.displayName).toBe('Yassine');
      expect(sanitized.user.passwordHash).toBeUndefined();
      expect(sanitized.user.email).toBeUndefined();
      expect(sanitized.user.whatsappNumber).toBeUndefined();
      expect(sanitized.user.role).toBeUndefined();
    });

    it('exposes only the authenticated participant own QR payload', () => {
      const rawMeeting = {
        id: 'm1',
        initiator: { id: 'uA', displayName: 'Alice', passwordHash: 'hashA' },
        responder: { id: 'uB', displayName: 'Bob', passwordHash: 'hashB' },
        qrPayloadInitiator: 'qr-A',
        qrPayloadResponder: 'qr-B',
      };

      const forA = sanitizeMeetingForUser(rawMeeting, 'uA');
      expect(forA.myQrPayload).toBe('qr-A');
      expect(forA.qrPayloadInitiator).toBe('qr-A');
      expect(forA.qrPayloadResponder).toBeNull();
      expect((forA.initiator as any).passwordHash).toBeUndefined();

      const forB = sanitizeMeetingForUser(rawMeeting, 'uB');
      expect(forB.myQrPayload).toBe('qr-B');
      expect(forB.qrPayloadResponder).toBe('qr-B');
      expect(forB.qrPayloadInitiator).toBeNull();

      const forBroadcast = sanitizeMeetingForUser(rawMeeting, null);
      expect(forBroadcast.myQrPayload).toBeNull();
      expect(forBroadcast.qrPayloadInitiator).toBeNull();
      expect(forBroadcast.qrPayloadResponder).toBeNull();
    });
  });

  describe('Path Traversal & Upload Ownership Guards', () => {
    it('rejects directory traversal paths', () => {
      expect(() =>
        resolveSafePathUnder('/app/uploads/products', '../../.env'),
      ).toThrow(BadRequestException);
      expect(() =>
        resolveSafePathUnder('/app/uploads/products', '../secret.txt'),
      ).toThrow(BadRequestException);
    });

    it('forbids deleting another user image', async () => {
      const uploadSvc = new UploadService();
      await expect(
        uploadSvc.deleteImage('victimUser/temp/img.webp', 'attackerUser', false),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('SSRF Protection', () => {
    it('blocks localhost, cloud metadata IPs, private RFC1918 ranges, and non-HTTP protocols', async () => {
      expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
      expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
      expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
      expect(isPrivateOrReservedIp('::1')).toBe(true);
      expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

      await expect(assertSafeRemoteUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow(
        BadRequestException,
      );
      await expect(assertSafeRemoteUrl('http://localhost:3000/admin')).rejects.toThrow(
        BadRequestException,
      );
      await expect(assertSafeRemoteUrl('file:///etc/passwd')).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});
