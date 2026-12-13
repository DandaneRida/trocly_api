import { Body, Controller, Get, Post } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';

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

@Controller()
export class HealthController {
  private readonly clientCrashes: Array<Record<string, any>> = [];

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

  @Get('health/client-crashes')
  getClientCrashes() {
    return {
      count: this.clientCrashes.length,
      crashes: this.clientCrashes,
    };
  }
}
