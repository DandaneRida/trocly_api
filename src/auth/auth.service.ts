import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  ForbiddenException,
  Inject,
  Optional,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  createHash,
  randomBytes,
  randomInt,
  scryptSync,
  timingSafeEqual,
} from 'crypto';
import { safeEqual } from '../common/security.util';
import { RedisService } from '../common/redis.service';

import { UsersService } from '../users/users.service';
import { User } from '../users/user.entity';
import { RefreshToken } from './refresh-token.entity';

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(
  password: string,
  storedHash?: string | null,
): boolean {
  if (!password || !storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = scryptSync(password, salt, 64);
    if (keyBuf.length !== derived.length) return false;
    return timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

export function sanitizeUser(user: User) {
  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email || null,
    whatsappNumber: user.whatsappNumber,
    whatsappVerified: Boolean(user.whatsappVerified),
    role: user.role || 'user',
    isActive: user.isActive !== false,
    photo: user.photo || null,
    city: user.city ? { id: user.city.id, name: user.city.name } : null,
  };
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private twilioClient: any = null;
  private readonly TWILIO_WHATSAPP_FROM =
    process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+1234567890';
  private readonly MAX_OTP_ATTEMPTS = 5;

  constructor(
    private jwtService: JwtService,
    private usersService: UsersService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    @InjectRepository(RefreshToken)
    private refreshTokenRepo: Repository<RefreshToken>,
    @Optional() private dataSource?: DataSource,
    @Optional() private redisService?: RedisService,
  ) {}

  private async otpStoreGet(key: string): Promise<string | undefined> {
    if (this.redisService?.isReady) {
      const val = await this.redisService.get(`trocly:${key}`);
      if (val !== null) return val;
    }
    const val = await this.cacheManager.get<string | number>(key);
    return val != null ? String(val) : undefined;
  }

  private async otpStoreSet(
    key: string,
    value: string | number,
    ttlMs: number,
  ): Promise<void> {
    if (this.redisService?.isReady) {
      await this.redisService.set(`trocly:${key}`, String(value), ttlMs);
    }
    await this.cacheManager.set(key, value, ttlMs);
  }

  private async otpStoreDel(key: string): Promise<void> {
    if (this.redisService?.isReady) {
      await this.redisService.del(`trocly:${key}`);
    }
    await this.cacheManager.del(key);
  }

  async onModuleInit() {
    if (!this.dataSource) return;
    try {
      await this.dataSource.query(`
        ALTER TABLE users
          ADD COLUMN IF NOT EXISTS email varchar(255),
          ADD COLUMN IF NOT EXISTS password_hash text,
          ADD COLUMN IF NOT EXISTS whatsapp_verified boolean NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS role varchar(32) NOT NULL DEFAULT 'user',
          ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
      `);
      await this.dataSource
        .query(
          `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users (LOWER(email)) WHERE email IS NOT NULL;`,
        )
        .catch(() => {});
    } catch (err: any) {
      this.logger.warn(`Users schema guard warning: ${err?.message || err}`);
    }
  }

  private async getTwilioClient(): Promise<any | null> {
    if (this.twilioClient) return this.twilioClient;
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    if (
      process.env.ENABLE_TWILIO_WHATSAPP === 'true' &&
      accountSid &&
      authToken
    ) {
      const { Twilio } = await import('twilio');
      this.twilioClient = new Twilio(accountSid, authToken);
      return this.twilioClient;
    }
    return null;
  }

  private generateOTP(): string {
    return randomInt(100000, 1000000).toString();
  }

  private async revokeAllRefreshTokensForUser(userId: string): Promise<void> {
    try {
      if (typeof this.refreshTokenRepo?.createQueryBuilder === 'function') {
        await this.refreshTokenRepo
          .createQueryBuilder()
          .update(RefreshToken)
          .set({ revokedAt: new Date() })
          .where('user_id = :userId AND revoked_at IS NULL', { userId })
          .execute();
      }
    } catch {
      // Ignore in mocked unit tests
    }
  }

  normalizeMoroccanPhone(phoneNumber: string): string {
    let digits = (phoneNumber || '').replace(/\D/g, '');
    if (digits.startsWith('00212')) {
      digits = digits.slice(2);
    } else if (digits.startsWith('0') && digits.length === 10) {
      digits = '212' + digits.slice(1);
    } else if (digits.length === 9 && /^[5-7]/.test(digits)) {
      digits = '212' + digits;
    }

    if (!/^212\d{9}$/.test(digits)) {
      throw new BadRequestException(
        'Numéro marocain invalide. Utilisez le format 06XXXXXXXX ou +2126XXXXXXXX.',
      );
    }
    return digits;
  }

  private formatWhatsAppNumber(phoneNumber: string): string {
    return `whatsapp:+${this.normalizeMoroccanPhone(phoneNumber)}`;
  }

  private async sendViaMetaWhatsApp(
    toDigits: string,
    otp: string,
  ): Promise<{ sent: boolean; messageId?: string }> {
    const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
    const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    const apiVersion = (process.env.WHATSAPP_API_VERSION || 'v25.0').trim();

    if (!phoneNumberId || !accessToken) {
      return { sent: false };
    }

    const isJestNumeric =
      process.env.JEST_WORKER_ID !== undefined &&
      /^\d+$/.test(process.env.JEST_WORKER_ID);

    if (isJestNumeric && process.env.TEST_META_WHATSAPP !== 'true') {
      return { sent: false };
    }

    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      to: toDigits,
      type: 'text',
      text: {
        preview_url: false,
        body: `Votre code de confirmation Trocly est : ${otp}. Valable 10 minutes.`,
      },
    };

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });

      const rawText = await response.text();
      let data: any = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = { raw: rawText };
      }

      if (!response.ok) {
        const metaErr =
          data?.error?.message || data?.raw || `HTTP ${response.status}`;
        const metaCode = data?.error?.code ? ` (code ${data.error.code})` : '';
        this.logger.warn(
          `[META WHATSAPP] Échec d'envoi vers ${toDigits}${metaCode}: ${metaErr}`,
        );
        return { sent: false };
      }

      const messageId = data?.messages?.[0]?.id as string | undefined;
      this.logger.log(
        `[META WHATSAPP] Code OTP envoyé vers ${toDigits} (wamid: ${messageId || 'ok'})`,
      );
      return { sent: true, messageId };
    } catch (error: any) {
      this.logger.warn(
        `[META WHATSAPP] Erreur réseau vers ${toDigits}: ${error?.message || error}`,
      );
      return { sent: false };
    }
  }

  // ==================== EMAIL + PASSWORD + 1-TIME WHATSAPP ====================

  /**
   * Register with email + password + Moroccan WhatsApp number.
   * Sends ONE WhatsApp OTP to verify the phone once; future logins use email+password + persistent session!
   */
  async register(data: {
    email: string;
    password: string;
    displayName: string;
    phoneNumber: string;
    cityId?: number;
  }) {
    const email = (data.email || '').trim().toLowerCase();
    const password = (data.password || '').trim();
    const displayName = (data.displayName || '').trim();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('Adresse e-mail invalide.');
    }
    if (password.length < 6) {
      throw new BadRequestException(
        'Le mot de passe doit contenir au moins 6 caractères.',
      );
    }
    if (!displayName) {
      throw new BadRequestException('Le nom d\'affichage est requis.');
    }

    const normalizedDigits = this.normalizeMoroccanPhone(data.phoneNumber);
    const canonicalPlus = `+${normalizedDigits}`;

    const existingEmail = await this.usersService.findByEmail(email);
    if (existingEmail) {
      throw new ConflictException(
        'Un compte existe déjà avec cette adresse e-mail. Connectez-vous directement.',
      );
    }

    const existingPhone = await this.usersService.findByWhatsapp(canonicalPlus);
    if (existingPhone) {
      throw new ConflictException(
        'Ce numéro WhatsApp est déjà associé à un autre compte. Connectez-vous via WhatsApp OTP ou votre e-mail.',
      );
    }

    await this.usersService.create({
      email,
      passwordHash: hashPassword(password),
      displayName,
      whatsappNumber: canonicalPlus,
      whatsappVerified: false,
      role: 'user',
      isActive: true,
      city: { id: Number(data.cityId || 1) } as any,
    });

    const otpRes = await this.sendOtp(canonicalPlus);
    return {
      requiresWhatsappVerification: true,
      phoneNumber: canonicalPlus,
      whatsappSent: otpRes.whatsappSent,
      message:
        'Inscription réussie ! Vérifiez votre WhatsApp une seule fois avec le code envoyé.',
    };
  }

  /**
   * Login with email + password (NO WhatsApp OTP if already verified once!)
   */
  async loginWithEmail(emailRaw: string, passwordRaw: string) {
    const email = (emailRaw || '').trim().toLowerCase();
    const password = (passwordRaw || '').trim();

    if (!email || !password) {
      throw new BadRequestException('E-mail et mot de passe requis.');
    }

    const user =
      typeof (this.usersService as any).findByEmailWithPassword === 'function'
        ? await (this.usersService as any).findByEmailWithPassword(email)
        : await this.usersService.findByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw new UnauthorizedException('E-mail ou mot de passe incorrect.');
    }

    if (user.isActive === false) {
      throw new ForbiddenException(
        'Votre compte a été suspendu par un administrateur.',
      );
    }

    // One-time WhatsApp verification if not yet verified
    if (!user.whatsappVerified) {
      const otpRes = await this.sendOtp(user.whatsappNumber);
      return {
        requiresWhatsappVerification: true,
        phoneNumber: user.whatsappNumber,
        whatsappSent: otpRes.whatsappSent,
        message:
          'Dernière étape : vérifiez votre numéro WhatsApp une seule fois pour activer votre compte.',
      };
    }

    // Already verified once -> instant login, ZERO WhatsApp OTP!
    const tokens = await this.generateTokens(user);
    return {
      ...tokens,
      requiresWhatsappVerification: false,
      user: sanitizeUser(user),
    };
  }

  /**
   * 1-Click Google Sign-In:
   * - Verifies Google OAuth idToken (oauth2.googleapis.com/tokeninfo) or accessToken (googleapis.com/oauth2/v3/userinfo)
   * - In local/offline demo mode (OTP_PROVIDER=mock or NODE_ENV!=production), also supports instant offline Google picker
   * - Automatically creates or links the user by email with zero password and zero OTP!
   */
  async loginWithGoogle(data: {
    idToken?: string;
    accessToken?: string;
    email?: string;
    displayName?: string;
    photoUrl?: string;
    cityId?: number;
  }) {
    let verifiedEmail = '';
    let verifiedName = '';
    let verifiedPicture = '';

    // 1. Verify real Google ID Token if provided
    if (data.idToken && data.idToken.trim()) {
      try {
        const res = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(data.idToken.trim())}`,
          { signal: AbortSignal.timeout(6000) },
        );
        if (!res.ok) {
          throw new UnauthorizedException('Jeton Google (idToken) invalide ou expiré.');
        }
        const info: any = await res.json();
        const rawClientIds = (
          process.env.GOOGLE_CLIENT_ID ||
          '789135336452-e4o96rkgb81n734ef0fv08a1fsa078i2.apps.googleusercontent.com'
        ).trim();
        const allowedClientIds = rawClientIds
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
        if (
          allowedClientIds.length > 0 &&
          (!info.aud || !allowedClientIds.includes(String(info.aud).trim()))
        ) {
          throw new UnauthorizedException('Audience Google Client ID non autorisée.');
        }
        if (info.email_verified !== true && info.email_verified !== 'true') {
          throw new UnauthorizedException('Adresse e-mail Google non vérifiée.');
        }
        verifiedEmail = (info.email || '').toString().trim().toLowerCase();
        verifiedName = (info.name || info.given_name || '').toString().trim();
        verifiedPicture = (info.picture || '').toString().trim();
      } catch (err: any) {
        if (err instanceof UnauthorizedException) throw err;
        throw new UnauthorizedException(
          `Impossible de vérifier le jeton Google : ${err?.message || err}`,
        );
      }
    }
    // 2. Verify real Google OAuth2 Access Token (audience + verified email) if provided
    else if (data.accessToken && data.accessToken.trim()) {
      try {
        const rawClientIds = (
          process.env.GOOGLE_CLIENT_ID ||
          '789135336452-e4o96rkgb81n734ef0fv08a1fsa078i2.apps.googleusercontent.com'
        ).trim();
        const allowedClientIds = rawClientIds
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);

        const tokenInfoRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(data.accessToken.trim())}`,
          { signal: AbortSignal.timeout(6000) },
        );
        if (!tokenInfoRes.ok) {
          throw new UnauthorizedException('Access token Google invalide ou expiré.');
        }
        const tokenInfo: any = await tokenInfoRes.json();
        const aud = String(tokenInfo.aud || tokenInfo.azp || '').trim();
        if (allowedClientIds.length > 0 && (!aud || !allowedClientIds.includes(aud))) {
          throw new UnauthorizedException('Audience Google Client ID non autorisée.');
        }

        const res = await fetch(
          'https://www.googleapis.com/oauth2/v3/userinfo',
          {
            headers: { Authorization: `Bearer ${data.accessToken.trim()}` },
            signal: AbortSignal.timeout(6000),
          },
        );
        if (!res.ok) {
          throw new UnauthorizedException('Access token Google invalide ou expiré.');
        }
        const info: any = await res.json();
        if (info.email_verified !== true && info.email_verified !== 'true') {
          throw new UnauthorizedException('Adresse e-mail Google non vérifiée.');
        }
        verifiedEmail = (info.email || '').toString().trim().toLowerCase();
        verifiedName = (info.name || info.given_name || '').toString().trim();
        verifiedPicture = (info.picture || '').toString().trim();
      } catch (err: any) {
        if (err instanceof UnauthorizedException) throw err;
        throw new UnauthorizedException(
          `Impossible de vérifier le compte Google : ${err?.message || err}`,
        );
      }
    }
    // 3. Automated test fallback ONLY when NODE_ENV === 'test'
    else {
      if (process.env.NODE_ENV !== 'test') {
        throw new BadRequestException('Jeton Google OAuth (idToken) requis.');
      }
      verifiedEmail = (data.email || '').trim().toLowerCase();
      verifiedName = (data.displayName || '').trim();
      verifiedPicture = (data.photoUrl || '').trim();
    }

    if (!verifiedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(verifiedEmail)) {
      throw new BadRequestException('Adresse e-mail Google invalide.');
    }

    let user = await this.usersService.findByEmail(verifiedEmail);

    if (user) {
      if (user.isActive === false) {
        throw new ForbiddenException(
          'Votre compte a été suspendu par un administrateur.',
        );
      }
      let changed = false;
      if (!user.photo && verifiedPicture) {
        user.photo = verifiedPicture;
        changed = true;
      }
      if (changed) {
        user = await this.usersService.save(user);
      }
    } else {
      const fallbackName =
        verifiedName ||
        verifiedEmail
          .split('@')[0]
          .replace(/[._-]+/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase());
      const syntheticWhatsapp = `google:${createHash('sha1')
        .update(verifiedEmail)
        .digest('hex')
        .slice(0, 14)}`;

      user = await this.usersService.create({
        email: verifiedEmail,
        displayName: fallbackName || 'Membre Google',
        whatsappNumber: syntheticWhatsapp,
        whatsappVerified: true,
        passwordHash: null,
        photo: verifiedPicture || undefined,
        role: 'user',
        isActive: true,
        city: { id: Number(data.cityId) || 1 } as any,
      });
      user = (await this.usersService.findById(user.id)) || user;
    }

    const tokens = await this.generateTokens(user);
    return {
      ...tokens,
      requiresWhatsappVerification: false,
      provider: 'google',
      user: sanitizeUser(user),
    };
  }

  async getMe(userId: string) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException('Utilisateur introuvable.');
    }
    if (user.isActive === false) {
      throw new ForbiddenException('Compte suspendu.');
    }
    return sanitizeUser(user);
  }

  private maskPhone(phone: string): string {
    const digits = (phone || '').replace(/\D/g, '');
    if (digits.length < 6) return '+212 ••••••••';
    return `+${digits.slice(0, 4)}•••••${digits.slice(-2)}`;
  }

  /**
   * Step 1 of Forgotten Password: look up account by email and send a 6-digit OTP to its WhatsApp number.
   */
  async forgotPassword(emailRaw: string): Promise<{
    message: string;
    messageAr: string;
    maskedPhone: string;
    whatsappSent: boolean;
  }> {
    const email = (emailRaw || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('Adresse e-mail invalide.');
    }

    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new BadRequestException(
        'Aucun compte trouvé avec cette adresse e-mail.',
      );
    }
    if (user.isActive === false) {
      throw new ForbiddenException(
        'Votre compte a été suspendu par un administrateur.',
      );
    }
    if (!user.whatsappNumber) {
      throw new BadRequestException(
        'Aucun numéro WhatsApp associé à ce compte.',
      );
    }

    const normalizedDigits = this.normalizeMoroccanPhone(user.whatsappNumber);
    const otp = this.generateOTP();
    const ttlMs = 600_000; // 10 minutes
    await this.otpStoreSet(`reset_otp_${email}`, otp, ttlMs);
    await this.otpStoreDel(`reset_otp_attempts_${email}`);

    const metaResult = await this.sendViaMetaWhatsApp(normalizedDigits, otp);
    if (process.env.NODE_ENV !== 'production') {
      this.logger.log(
        `[PASSWORD RESET OTP] Code (dev) pour ${email} (+${normalizedDigits}) : ${otp} (valable 10 min)`,
      );
    } else if (!metaResult.sent) {
      this.logger.warn(
        `[PASSWORD RESET OTP] Échec d'envoi WhatsApp pour ${email} (OTP non journalisé en production)`,
      );
    }

    const maskedPhone = this.maskPhone(normalizedDigits);
    return {
      message: `Code de réinitialisation envoyé sur votre WhatsApp (${maskedPhone}). Valable 10 minutes.`,
      messageAr: `تم إرسال رمز إعادة التعيين إلى واتساب الخاص بك (${maskedPhone}). صالح لمدة 10 دقائق.`,
      maskedPhone,
      whatsappSent: metaResult.sent,
    };
  }

  /**
   * Step 2 of Forgotten Password: verify the 6-digit OTP and replace the user's password hash.
   */
  async resetPassword(
    emailRaw: string,
    codeRaw: string,
    newPasswordRaw: string,
  ): Promise<{ success: boolean; message: string; messageAr: string }> {
    const email = (emailRaw || '').trim().toLowerCase();
    const code = (codeRaw || '').trim();
    const newPassword = (newPasswordRaw || '').trim();

    if (!email || !code) {
      throw new BadRequestException('E-mail et code de vérification requis.');
    }
    if (newPassword.length < 6) {
      throw new BadRequestException(
        'Le nouveau mot de passe doit contenir au moins 6 caractères.',
      );
    }

    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new BadRequestException(
        'Aucun compte trouvé avec cette adresse e-mail.',
      );
    }
    if (user.isActive === false) {
      throw new ForbiddenException(
        'Votre compte a été suspendu par un administrateur.',
      );
    }

    const attemptsKey = `reset_otp_attempts_${email}`;
    const attempts = Number((await this.otpStoreGet(attemptsKey)) || 0);
    if (attempts >= this.MAX_OTP_ATTEMPTS) {
      await this.otpStoreDel(`reset_otp_${email}`);
      throw new UnauthorizedException(
        'Trop de tentatives échouées. Veuillez demander un nouveau code.',
      );
    }

    const savedOtp = await this.otpStoreGet(`reset_otp_${email}`);
    const isValid = savedOtp != null && safeEqual(code, savedOtp);

    if (!isValid) {
      await this.otpStoreSet(attemptsKey, attempts + 1, 600_000);
      throw new UnauthorizedException(
        'Code de réinitialisation invalide ou expiré.',
      );
    }

    await this.otpStoreDel(`reset_otp_${email}`);
    await this.otpStoreDel(attemptsKey);
    user.passwordHash = hashPassword(newPassword);
    user.whatsappVerified = true;
    await this.usersService.save(user);
    await this.revokeAllRefreshTokensForUser(user.id);

    return {
      success: true,
      message:
        'Mot de passe réinitialisé avec succès ! Vous pouvez maintenant vous connecter.',
      messageAr:
        'تم تغيير كلمة المرور بنجاح! يمكنك تسجيل الدخول الآن.',
    };
  }

  // ==================== OTP ENDPOINTS ====================

  async sendOtp(
    phoneNumber: string,
  ): Promise<{ message: string; sid?: string; whatsappSent?: boolean }> {
    const normalizedDigits = this.normalizeMoroccanPhone(phoneNumber);
    const otp = this.generateOTP();

    const ttlMs = 600_000;
    await this.otpStoreSet(`otp_${normalizedDigits}`, otp, ttlMs);
    await this.otpStoreDel(`otp_attempts_${normalizedDigits}`);

    const metaResult = await this.sendViaMetaWhatsApp(normalizedDigits, otp);
    let externalId: string | undefined = metaResult.messageId;

    if (!metaResult.sent && process.env.ENABLE_TWILIO_WHATSAPP === 'true') {
      try {
        const client = await this.getTwilioClient();
        if (client) {
          const whatsappNumber = this.formatWhatsAppNumber(phoneNumber);
          const message = await client.messages.create({
            from: this.TWILIO_WHATSAPP_FROM,
            to: whatsappNumber,
            body: `Votre code de confirmation Trocly est : ${otp}. Valable 10 minutes.`,
          });
          externalId = message.sid;
          this.logger.log(
            `[TWILIO] OTP envoyé vers +${normalizedDigits} (SID: ${message.sid})`,
          );
        }
      } catch (error: any) {
        this.logger.warn(`[TWILIO ERROR] ${error?.message || error}`);
      }
    }

    if (process.env.NODE_ENV !== 'production') {
      this.logger.log(
        `[OTP] Code de confirmation (dev) pour +${normalizedDigits} : ${otp} (valable 10 min)`,
      );
    } else if (!metaResult.sent) {
      this.logger.warn(
        `[OTP] Échec d'envoi WhatsApp pour +${normalizedDigits} (OTP non journalisé en production)`,
      );
    }

    return {
      message: 'Code de confirmation envoyé via WhatsApp. Valable 10 minutes.',
      sid: externalId,
      whatsappSent: metaResult.sent,
    };
  }

  async verifyOtp(
    phoneNumber: string,
    code: string,
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    isNewUser: boolean;
    user?: ReturnType<typeof sanitizeUser>;
  }> {
    const normalizedDigits = this.normalizeMoroccanPhone(phoneNumber);
    const otpKey = `otp_${normalizedDigits}`;
    const attemptsKey = `otp_attempts_${normalizedDigits}`;

    const attempts = Number((await this.otpStoreGet(attemptsKey)) || 0);
    if (attempts >= this.MAX_OTP_ATTEMPTS) {
      await this.otpStoreDel(otpKey);
      throw new UnauthorizedException(
        'Trop de tentatives échouées. Veuillez demander un nouveau code.',
      );
    }

    const savedOtp = await this.otpStoreGet(otpKey);
    const trimmedCode = (code || '').trim();
    const isValid = savedOtp != null && safeEqual(trimmedCode, savedOtp);

    if (!isValid) {
      await this.otpStoreSet(attemptsKey, attempts + 1, 600_000);
      throw new UnauthorizedException('Invalid or expired OTP code.');
    }

    await this.otpStoreDel(otpKey);
    await this.otpStoreDel(attemptsKey);

    const canonicalPlus = `+${normalizedDigits}`;
    const user =
      (await this.usersService.findByWhatsapp(phoneNumber)) ||
      (phoneNumber !== canonicalPlus
        ? await this.usersService.findByWhatsapp(canonicalPlus)
        : null);

    if (!user) {
      const tempPayload = { sub: canonicalPlus, pendingProfile: true };
      const tempToken = this.jwtService.sign(tempPayload, { expiresIn: '1h' });
      return {
        accessToken: tempToken,
        isNewUser: true,
      };
    }

    if (user.isActive === false) {
      throw new ForbiddenException(
        'Votre compte a été suspendu par un administrateur.',
      );
    }

    // Permanently mark WhatsApp as verified once!
    if (!user.whatsappVerified && typeof this.usersService.save === 'function') {
      user.whatsappVerified = true;
      await this.usersService.save(user);
    }

    const tokens = await this.generateTokens(user);
    return {
      ...tokens,
      isNewUser: false,
      user: sanitizeUser(user),
    };
  }

  // ==================== PROFILE & TOKEN MANAGEMENT ====================

  async completeProfile(
    phoneNumber: string,
    displayName: string,
    cityId: number,
    email?: string,
    password?: string,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    user: ReturnType<typeof sanitizeUser>;
  }> {
    if (!displayName || !cityId) {
      throw new BadRequestException('Display name and city are required.');
    }

    const userData: Partial<User> = {
      whatsappNumber: phoneNumber,
      displayName: displayName.trim(),
      whatsappVerified: true,
      role: 'user',
      isActive: true,
      city: { id: cityId } as any,
    };

    if (email && email.trim()) {
      userData.email = email.trim().toLowerCase();
    }
    if (password && password.trim().length >= 6) {
      userData.passwordHash = hashPassword(password.trim());
    }

    const newUser = await this.usersService.create(userData);
    const tokens = await this.generateTokens(newUser);
    return {
      ...tokens,
      user: sanitizeUser(newUser),
    };
  }

  async generateTokens(
    user: User,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const payload = {
      sub: user.id,
      role: user.role || 'user',
      email: user.email || undefined,
      phone: user.whatsappNumber,
    };

    // 2-hour access token + 30-day rotating refresh token
    const accessToken = this.jwtService.sign(payload, { expiresIn: '2h' });

    const plainRefreshToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256')
      .update(plainRefreshToken)
      .digest('hex');

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    const rt = this.refreshTokenRepo.create({
      user: { id: user.id },
      tokenHash,
      expiresAt,
    });

    await this.refreshTokenRepo.save(rt);

    return {
      accessToken,
      refreshToken: plainRefreshToken,
    };
  }

  async refresh(
    refreshToken: string,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    user: ReturnType<typeof sanitizeUser>;
  }> {
    const tokenHash = createHash('sha256').update(refreshToken).digest('hex');

    const rt = await this.refreshTokenRepo.findOne({
      where: { tokenHash },
      relations: { user: { city: true } },
    });

    if (!rt || rt.revokedAt || rt.expiresAt < new Date()) {
      throw new UnauthorizedException(
        'Invalid, expired, or revoked refresh token.',
      );
    }

    if (rt.user?.isActive === false) {
      throw new ForbiddenException('Compte suspendu.');
    }

    rt.revokedAt = new Date();
    await this.refreshTokenRepo.save(rt);

    const tokens = await this.generateTokens(rt.user);
    return {
      ...tokens,
      user: sanitizeUser(rt.user),
    };
  }

  async logout(refreshToken: string): Promise<{ message: string }> {
    const tokenHash = createHash('sha256').update(refreshToken).digest('hex');

    const rt = await this.refreshTokenRepo.findOne({
      where: { tokenHash },
    });

    if (rt && !rt.revokedAt) {
      rt.revokedAt = new Date();
      await this.refreshTokenRepo.save(rt);
    }

    return { message: 'Logged out successfully.' };
  }
}
