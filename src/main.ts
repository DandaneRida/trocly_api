import * as dns from 'dns';
import * as net from 'net';
import * as dotenv from 'dotenv';
import { ValidationPipe } from '@nestjs/common';
dotenv.config();

try {
  dns.setDefaultResultOrder('ipv4first');
  if (typeof net.setDefaultAutoSelectFamily === 'function') {
    net.setDefaultAutoSelectFamily(false);
  }
} catch {
  // Ignore if unsupported
}

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: '2mb' });
  app.useBodyParser('urlencoded', { limit: '2mb', extended: true });

  // HTTP security headers (OWASP baseline)
  app.use((_req: any, res: any, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(self), geolocation=(self), microphone=(self)',
    );
    if (process.env.NODE_ENV === 'production') {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }
    next();
  });

  const allowedOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const isProd = process.env.NODE_ENV === 'production';
  app.enableCors({
    origin:
      allowedOrigins.length > 0
        ? allowedOrigins
        : isProd
          ? false
          : true,
    credentials: allowedOrigins.length > 0 || !isProd,
  });

  // Global input validation & normalized exception handling
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidUnknownValues: true,
      validationError: { target: false },
    }),
  );

  // Serve uploaded images publicly
  app.useStaticAssets(join(process.cwd(), 'uploads'), {
    prefix: '/uploads/',
  });

  // Open HTTP port immediately so cloud liveness probes succeed fast on free-tier CPUs
  const port = Number(process.env.PORT || process.env.API_PORT || 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`Trocly API listening on http://0.0.0.0:${port}`);

  // Mount OpenAPI / Swagger lazily only when enabled (disabled by default in production)
  const enableSwagger =
    process.env.DISABLE_SWAGGER !== 'true' &&
    (!isProd || process.env.ENABLE_SWAGGER === 'true');
  if (enableSwagger) {
    setImmediate(async () => {
      try {
        const { DocumentBuilder, SwaggerModule } = await import(
          '@nestjs/swagger'
        );
        const config = new DocumentBuilder()
          .setTitle('Trocly API')
          .setDescription(
            'API de la plateforme de troc local Trocly (PI_4A_12 · ENSAM Meknès) — Auth OTP WhatsApp, Annonces, Smart Matching, Favoris, Offres multi-objets & contre-offres, Chat temps réel, RDV double scan QR, Avis mutuels, Signalements & Admin.',
          )
          .setVersion('2.0')
          .addBearerAuth()
          .addTag('auth', 'Connexion OTP WhatsApp (+212), JWT & Refresh Token rotatif')
          .addTag('listings', 'Annonces, filtres, règle anti-doublon B2 & Smart Matching')
          .addTag('favorites', 'Favoris / Wishlist synchronisés')
          .addTag('cities', 'Villes marocaines')
          .addTag('offers', 'Offres multi-objets avec soulte & contre-offres')
          .addTag('messages', 'Messagerie temps réel (REST + Socket.IO)')
          .addTag('notifications', 'Notifications in-app et push FCM V1')
          .addTag('meetings', 'Rendez-vous, QR codes HMAC, double scan, annulation & expiration +2h')
          .addTag('reviews', 'Avis mutuels à l\'aveugle & score de confiance')
          .addTag('reports', 'Signalements & modération')
          .addTag('admin', 'Statistiques & modération back-office')
          .build();

        const document = SwaggerModule.createDocument(app, config);
        SwaggerModule.setup('api/docs', app, document);
        console.log(`OpenAPI docs available at http://localhost:${port}/api/docs`);
      } catch (err: any) {
        console.warn('Swagger setup skipped:', err?.message || err);
      }
    });
  }
}
bootstrap();
