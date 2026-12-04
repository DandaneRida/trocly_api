import { jest } from '@jest/globals';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';

describe('AuthService — Meta WhatsApp Cloud API OTP', () => {
  let service: AuthService;
  const store = new Map<string, string>();
  const mockCache = {
    set: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    get: jest.fn(async (k: string) => store.get(k)),
    del: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  } as any;
  const mockJwt = {
    sign: jest.fn(() => 'signed-jwt-token'),
  } as any;
  const mockUsers = {
    findByWhatsapp: jest.fn(async () => null),
    findByEmail: jest.fn(async () => null),
    save: jest.fn(async (u: any) => u),
  } as any;
  const mockRefreshRepo = {
    create: jest.fn((v) => v),
    save: jest.fn(async (v) => v),
  } as any;

  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    store.clear();
    jest.clearAllMocks();
    process.env.TEST_META_WHATSAPP = 'true';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '999999999999999';
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-meta-token-not-real';
    process.env.WHATSAPP_API_VERSION = 'v25.0';
    service = new AuthService(mockJwt, mockUsers, mockCache, mockRefreshRepo);
  });

  afterAll(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('normalizes Moroccan phone numbers to 212XXXXXXXXX without + or spaces', () => {
    expect(service.normalizeMoroccanPhone('0675629431')).toBe('212675629431');
    expect(service.normalizeMoroccanPhone('+212 675 62 94 31')).toBe(
      '212675629431',
    );
    expect(service.normalizeMoroccanPhone('00212675629431')).toBe(
      '212675629431',
    );
    expect(() => service.normalizeMoroccanPhone('+33612345678')).toThrow(
      BadRequestException,
    );
  });

  it('sends 6-digit OTP text message via Meta Graph API v25.0 and verifies it', async () => {
    let capturedUrl = '';
    let capturedOptions: any = null;

    global.fetch = jest.fn(async (url: any, options: any) => {
      capturedUrl = String(url);
      capturedOptions = options;
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ messages: [{ id: 'wamid.TEST123' }] }),
      } as any;
    }) as any;

    const res = await service.sendOtp('06 75 62 94 31');
    expect(res.whatsappSent).toBe(true);
    expect(res.sid).toBe('wamid.TEST123');
    expect(capturedUrl).toBe(
      'https://graph.facebook.com/v25.0/999999999999999/messages',
    );
    expect(capturedOptions.headers.Authorization).toBe(
      'Bearer test-meta-token-not-real',
    );

    const parsedBody = JSON.parse(capturedOptions.body);
    expect(parsedBody.messaging_product).toBe('whatsapp');
    expect(parsedBody.to).toBe('212675629431');
    expect(parsedBody.type).toBe('text');
    expect(parsedBody.text.body).toMatch(
      /^Votre code de confirmation Trocly est : \d{6}\. Valable 10 minutes\.$/,
    );

    const savedOtp = store.get('otp_212675629431')!;
    expect(savedOtp).toMatch(/^\d{6}$/);

    const verifyRes = await service.verifyOtp('+212675629431', savedOtp);
    expect(verifyRes.isNewUser).toBe(true);
    expect(verifyRes.accessToken).toBe('signed-jwt-token');
  });

  it('does not crash when Meta API returns 400 (e.g. 24h window closed) and keeps OTP verifiable', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          error: {
            message: 'Re-engagement message (24h window closed)',
            code: 131047,
          },
        }),
    })) as any;

    const res = await service.sendOtp('0675629431');
    expect(res.whatsappSent).toBe(false);

    const savedOtp = store.get('otp_212675629431')!;
    expect(savedOtp).toMatch(/^\d{6}$/);

    const verifyRes = await service.verifyOtp('0675629431', savedOtp);
    expect(verifyRes.accessToken).toBe('signed-jwt-token');
  });

  it('sends WhatsApp reset OTP and resets password hash via forgotPassword + resetPassword', async () => {
    const fakeUser: any = {
      id: 'user-reset-1',
      email: 'ahmed@trocly.ma',
      whatsappNumber: '+212675629431',
      whatsappVerified: true,
      isActive: true,
      passwordHash: 'old-hash',
    };
    mockUsers.findByEmail.mockResolvedValueOnce(fakeUser);
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ messages: [{ id: 'wamid.RESET' }] }),
    })) as any;

    const forgotRes = await service.forgotPassword('ahmed@trocly.ma');
    expect(forgotRes.whatsappSent).toBe(true);
    expect(forgotRes.maskedPhone).toContain('31');

    const resetOtp = store.get('reset_otp_ahmed@trocly.ma')!;
    expect(resetOtp).toMatch(/^\d{6}$/);

    mockUsers.findByEmail.mockResolvedValueOnce(fakeUser);
    const resetRes = await service.resetPassword(
      'ahmed@trocly.ma',
      resetOtp,
      'NouveauPass2026!',
    );
    expect(resetRes.success).toBe(true);
    expect(fakeUser.passwordHash).not.toBe('old-hash');
    expect(fakeUser.passwordHash).toContain(':');
    expect(store.has('reset_otp_ahmed@trocly.ma')).toBe(false);
  });

  it('verifies Google idToken audience against GOOGLE_CLIENT_ID and rejects mismatches', async () => {
    process.env.GOOGLE_CLIENT_ID =
      '789135336452-e4o96rkgb81n734ef0fv08a1fsa078i2.apps.googleusercontent.com';

    const existingGoogleUser: any = {
      id: 'user-g-1',
      email: 'lhsnlhsn11@gmail.com',
      displayName: 'lhsn lhsn',
      whatsappNumber: 'google:abc',
      whatsappVerified: true,
      isActive: true,
      photo: 'https://lh3.googleusercontent.com/a/avatar',
    };
    mockUsers.findByEmail.mockResolvedValueOnce(existingGoogleUser);

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        aud: '789135336452-e4o96rkgb81n734ef0fv08a1fsa078i2.apps.googleusercontent.com',
        email: 'lhsnlhsn11@gmail.com',
        email_verified: 'true',
        name: 'lhsn lhsn',
        picture: 'https://lh3.googleusercontent.com/a/avatar',
      }),
    })) as any;

    const okRes = await service.loginWithGoogle({ idToken: 'valid-google-jwt' });
    expect(okRes.accessToken).toBe('signed-jwt-token');
    expect(okRes.provider).toBe('google');

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        aud: '999999999999-wrongclient.apps.googleusercontent.com',
        email: 'lhsnlhsn11@gmail.com',
        email_verified: 'true',
      }),
    })) as any;

    await expect(
      service.loginWithGoogle({ idToken: 'wrong-aud-jwt' }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
