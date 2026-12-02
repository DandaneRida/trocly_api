import {
  Controller,
  Post,
  Get,
  Body,
  Headers,
  Request,
  UseGuards,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RateLimit } from '../common/guards/rate-limit.guard';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * Register with Email + Password + 1-time WhatsApp verification
   */
  @Post('register')
  @RateLimit(8, 60_000)
  async register(
    @Body()
    body: {
      email: string;
      password: string;
      displayName: string;
      phoneNumber: string;
      cityId?: number;
    },
  ) {
    return this.authService.register(body);
  }

  /**
   * Login with Email + Password (zero OTP once WhatsApp is verified!)
   */
  @Post('login')
  @RateLimit(15, 60_000)
  async login(@Body() body: { email: string; password: string }) {
    return this.authService.loginWithEmail(body?.email, body?.password);
  }

  /**
   * 1-Click Google Sign-In (verifies Google idToken/accessToken, zero password required)
   */
  @Post('google')
  @RateLimit(15, 60_000)
  async googleSignIn(
    @Body()
    body: {
      idToken?: string;
      accessToken?: string;
      email?: string;
      displayName?: string;
      photoUrl?: string;
      cityId?: number;
    },
  ) {
    return this.authService.loginWithGoogle(body || {});
  }

  /**
   * Request a 6-digit WhatsApp OTP to reset forgotten password
   */
  @Post('forgot-password')
  @RateLimit(5, 60_000)
  async forgotPassword(@Body('email') email: string) {
    return this.authService.forgotPassword(email);
  }

  /**
   * Verify WhatsApp reset code and set a new password
   */
  @Post('reset-password')
  @RateLimit(10, 60_000)
  async resetPassword(
    @Body() body: { email: string; code: string; newPassword: string },
  ) {
    return this.authService.resetPassword(
      body?.email,
      body?.code,
      body?.newPassword,
    );
  }

  /**
   * Validate persisted session and return current user profile
   */
  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@Request() req: any) {
    return this.authService.getMe(req.user?.sub);
  }

  @Post('send-otp')
  @RateLimit(6, 60_000)
  async sendOtp(@Body('phoneNumber') phoneNumber: string) {
    if (!phoneNumber) {
      throw new BadRequestException('Le numéro de téléphone est requis.');
    }
    return this.authService.sendOtp(phoneNumber);
  }

  @Post('verify-otp')
  @RateLimit(10, 60_000)
  async verifyOtp(
    @Body('phoneNumber') phoneNumber: string,
    @Body('code') code: string,
  ) {
    if (!phoneNumber || !code) {
      throw new BadRequestException('Numéro et code requis.');
    }
    return this.authService.verifyOtp(phoneNumber, code);
  }

  @Post('complete-profile')
  async completeProfile(
    @Headers('authorization') authHeader: string,
    @Body('displayName') displayName: string,
    @Body('cityId') cityId: number,
    @Body('email') email?: string,
    @Body('password') password?: string,
  ) {
    if (!authHeader) {
      throw new UnauthorizedException('Token temporaire manquant.');
    }
    if (!displayName || !cityId) {
      throw new BadRequestException('Nom et ville requis.');
    }

    const token = authHeader.split(' ')[1];
    try {
      const decoded = this.jwtService.verify(token);
      if (!decoded.pendingProfile) {
        throw new UnauthorizedException(
          "Ce token n'est pas un token de création de profil.",
        );
      }
      return this.authService.completeProfile(
        decoded.sub,
        displayName,
        Number(cityId),
        email,
        password,
      );
    } catch {
      throw new UnauthorizedException('Token temporaire invalide ou expiré.');
    }
  }

  @Post('refresh')
  @RateLimit(20, 60_000)
  async refreshToken(@Body('refreshToken') refreshToken: string) {
    if (!refreshToken) {
      throw new BadRequestException('Le refreshToken est requis.');
    }
    return this.authService.refresh(refreshToken);
  }

  @Post('logout')
  async logout(@Body('refreshToken') refreshToken: string) {
    if (!refreshToken) {
      throw new BadRequestException('Le refreshToken est requis.');
    }
    return this.authService.logout(refreshToken);
  }
}
