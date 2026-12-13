import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { RateLimit } from '../common/guards/rate-limit.guard';

/**
 * Payload accepted from mobile/web clients for non-blocking crash telemetry.
 */
export class ClientCrashReportDto {
  @IsString()
  @MaxLength(1000)
  message!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  stack?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  platform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  route?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  appVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  timestamp?: string;
}

/**
 * Health check and bounded client crash telemetry endpoints.
 * Public health checks remain open for orchestrators; crash log inspection is admin-only.
 */
@Controller()
export class HealthController {
  private readonly clientCrashes: Array<Record<string, unknown>> = [];

  @Get()
  getRoot() {
    return {
      status: 'ok',
      service: 'trocly_api',
      version: '2.0',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('health')
  getHealth() {
    return {
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Records up to 50 recent client crash reports in an in-memory ring buffer.
   * Rate-limited to prevent telemetry flooding.
   */
  @RateLimit(15, 60_000)
  @Post('health/client-crash')
  reportClientCrash(@Body() body: ClientCrashReportDto) {
    const entry = {
      message: body.message,
      stack: body.stack || null,
      platform: body.platform || 'unknown',
      route: body.route || null,
      appVersion: body.appVersion || null,
      clientTimestamp: body.timestamp || null,
      receivedAt: new Date().toISOString(),
    };
    this.clientCrashes.unshift(entry);
    if (this.clientCrashes.length > 50) {
      this.clientCrashes.length = 50;
    }
    return {
      recorded: true,
      totalStored: this.clientCrashes.length,
    };
  }

  /**
   * Returns stored client crash telemetry. Restricted to authenticated administrators
   * so stack traces and internal routes are never exposed publicly.
   */
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('health/client-crashes')
  getClientCrashes() {
    return {
      count: this.clientCrashes.length,
      crashes: this.clientCrashes,
    };
  }
}
