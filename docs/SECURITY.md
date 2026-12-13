# Trocly API — Security Architecture & Threat Model

This document details the security controls implemented across `trocly_api` and the operational checklist required before deploying to production.

---

## 1. Authentication & Session Security

| Threat | Control Implemented | Source |
| :--- | :--- | :--- |
| Expired JWT replay | `ignoreExpiration: false` on HTTP `JwtStrategy` and Socket.IO `ChatGateway`; 2h access token TTL. | `src/auth/jwt.strategy.ts`, `src/messages/chat.gateway.ts` |
| Suspended / demoted user retains access | Live PostgreSQL lookup of `users.is_active` and `users.role` on every authenticated request and admin call; refresh tokens revoked immediately on suspension or password reset. | `src/auth/jwt.strategy.ts`, `src/auth/admin.guard.ts`, `src/admin/admin.service.ts` |
| OTP brute-force & bypass | Removed static `'123456'` bypass; uses `crypto.randomInt(100000, 1000000)`; single canonical cache key (`otp_<212digits>`) preventing replay; 5-attempt lockout; constant-time comparison (`safeEqual`); no OTP printed to stdout when `NODE_ENV=production`. | `src/auth/auth.service.ts` |
| Legacy phone-only account takeover | `POST /auth/register` rejects registration when the normalized Moroccan phone number already belongs to an existing account (`409 Conflict`). | `src/auth/auth.service.ts` |
| Default admin credentials | Removed hardcoded `admin@trocly.ma` / `TroclyAdmin2026!` fallbacks; env super-admin login requires explicit `ADMIN_EMAIL` + `ADMIN_PASSWORD` compared in constant time, and `/admin/login` is rate-limited (`5 req/min`). | `src/admin/admin.service.ts`, `src/admin/admin.controller.ts` |
| Google OAuth token spoofing | Validates both `idToken` and `accessToken` against Google `tokeninfo`, verifying allowed `GOOGLE_CLIENT_ID` audience and `email_verified === true`. | `src/auth/auth.service.ts` |
| Weak production secrets | `getJwtSecret()` and `getQrSecret()` fail fast at startup if `NODE_ENV=production` and secrets are missing, shorter than 16 characters, or match known placeholders. | `src/common/security.util.ts` |

---

## 2. Authorization, Privacy & Data Isolation

- **No Password Hash Leaks**: `User.passwordHash` is annotated with `@Column({ select: false })` and explicitly selected only during credential verification (`findByEmailWithPassword`, admin login).
- **Public Payload Sanitization**: `sanitizePublicUser`, `sanitizeListingForPublic`, `sanitizeOfferForUser`, `sanitizeMeetingForUser`, and `sanitizeReviewForPublic` strip `passwordHash`, `email`, `whatsappNumber`, and `role` from public responses.
- **QR Payload Isolation**: `GET /meetings/:id`, `POST /meetings/:id/accept`, and real-time WebSocket `meeting-updated` events expose only the authenticated participant's own `myQrPayload` while nulling the partner's QR payload.
- **IDOR Prevention**: Offers, meetings, chat rooms, uploads, and non-active listings strictly enforce ownership or participant checks (`403 Forbidden` otherwise).
- **Listing Status Integrity**: Owners cannot self-approve `pending_review -> active` or forge `exchanged` status via `PATCH /listings/:id/status`.
- **Crash Telemetry Isolation**: `POST /health/client-crash` is rate-limited (`15 req/min`), and `GET /health/client-crashes` requires `JwtAuthGuard + AdminGuard` so stack traces and internal routes are never leaked publicly.

---

## 3. Infrastructure, Input & Network Hardening

- **Input Validation**: Global `ValidationPipe` (`whitelist: true`, `transform: true`) combined with strict per-module `class-validator` DTOs and `ParseUUIDPipe` on all UUID route parameters.
- **SSRF Protection**: Remote image URLs sent to AI moderation pass through `assertSafeRemoteUrl` / `fetchSafeImageBuffer`, which validates HTTPS/HTTP scheme, resolves DNS (`dns.lookup(..., { all: true })`), blocks IPv4/IPv6 loopback, RFC 1918 private networks, link-local/cloud metadata (`169.254.169.254`), and disables unverified redirects.
- **Path Traversal Prevention**: Local image uploads and deletions confine file paths under the uploads root via `resolveSafePathUnder` and verify requester ownership before unlink.
- **AI Prompt Injection Mitigation**: Gemini moderation separates immutable system instructions (`systemInstruction`) from user content and sends API keys via the `x-goog-api-key` HTTP header rather than query parameters.
- **HTTP Headers & CORS**: Disables `x-powered-by`, enforces HSTS in production, enforces a 2 MB request body cap, restricts CORS to `CORS_ORIGINS`, disables Swagger by default in production, and redacts raw PostgreSQL/stack errors via `GlobalExceptionFilter`.
- **Anti-Spoofing Rate Limiting**: Relies on Express `trust proxy` + `req.ip` (never directly trusting client-forged `X-Forwarded-For` headers) with independent IP and normalized phone buckets.

---

## 4. Production Deployment Checklist

- [ ] Set `NODE_ENV=production`.
- [ ] Generate cryptographically random `JWT_SECRET` and `QR_SECRET` (`>= 32` characters each).
- [ ] Configure `CORS_ORIGINS` strictly to your deployed Admin & Web app origins.
- [ ] Keep `ENABLE_SWAGGER=false`.
- [ ] Provision an admin account in PostgreSQL (`role = 'admin'`) or supply strong `ADMIN_EMAIL` / `ADMIN_PASSWORD` secrets via vault/environment.
- [ ] Configure `REDIS_URL` if running more than one API replica.
- [ ] Configure `WHATSAPP_*` credentials for live OTP delivery and `GEMINI_API_KEY` for AI moderation.
