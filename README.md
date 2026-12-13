# Trocly API (`trocly_api`)

[![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-Realtime-010101?logo=socketdotio&logoColor=white)](https://socket.io/)
[![Redis](https://img.shields.io/badge/Redis-Optional%20Scale-DC382D?logo=redis&logoColor=white)](https://redis.io/)

Production backend powering **Trocly Morocco** (`PI_4A_12 · ENSAM Meknès`) — a zero-price, circular-economy bartering platform supporting multi-item trades, 3-way barter cycle detection (`A → B → C → A`), real-time negotiation chat, Safe Zone equidistant meeting orchestration, HMAC-SHA256 double-scan QR handovers, blind mutual reviews, and bilingual (French / Arabic) AI moderation.

---

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Core Capabilities](#core-capabilities)
- [Security Highlights](#security-highlights)
- [Quick Start](#quick-start)
- [Environment Variables](#environment-variables)
- [Database & Migrations](#database--migrations)
- [Quality Gates & Testing](#quality-gates--testing)
- [Docker & Deployment](#docker--deployment)
- [Technical Documentation](#technical-documentation)

---

## Architecture Overview

```mermaid
flowchart LR
    Mobile["Trocly Mobile\n(Flutter · iOS/Android/Web)"] -->|REST + JWT| API["Trocly API\n(NestJS 12 · Express)"]
    Mobile <-->|Socket.IO /chat| WS["ChatGateway\n(Real-time Messaging & QR Events)"]
    Admin["Trocly Admin SPA\n(React 19 · Vite 6)"] -->|REST + AdminGuard| API

    API --> DB[("PostgreSQL 16\nTypeORM + SQL Migrations\nGIN FTS + Pessimistic Locks")]
    API -.->|Optional Multi-Replica| Redis[("Redis (ioredis)\nDistributed Rate-Limit & OTP")]
    API --> AI["Google Gemini\nModeration, Vision & FR/AR Translation"]
    API --> WA["Meta WhatsApp Cloud API\nOne-Time OTP Verification"]
    API --> FCM["Firebase Cloud Messaging v1\nPush Notifications"]
    API --> Media["Cloudinary / Local Storage\nSharp WebP Optimization"]
```

### Double-Scan QR Handover Protocol

```mermaid
sequenceDiagram
    actor A as Initiator (User A)
    actor B as Responder (User B)
    participant API as Trocly API (PostgreSQL)

    A->>API: POST /meetings (offerId, Safe Zone, scheduledAt)
    API-->>B: WebSocket meeting-updated + Push Notification
    B->>API: POST /meetings/:id/accept
    API->>API: Sign unique HMAC-SHA256 QR payloads (qrA, qrB)
    API-->>A: Sanitized meeting (myQrPayload = qrA only)
    API-->>B: Sanitized meeting (myQrPayload = qrB only)
    Note over A,B: Physical meetup at Safe Zone
    A->>API: POST /meetings/qr/scan (payload = qrB)
    API-->>A: 1/2 scan confirmed (status: accepted)
    B->>API: POST /meetings/qr/scan (payload = qrA)
    API->>API: TX + pessimistic_write lock → VALIDATED, listings → EXCHANGED, cancel competing offers
    API-->>A: Validated + Public Certificate Ref (TRC-XXXXXXXX)
    API-->>B: Validated + Public Certificate Ref (TRC-XXXXXXXX)
```

---

## Core Capabilities

| Domain | Capabilities |
| :--- | :--- |
| **Authentication** | Email + `scrypt` password, 1-Click Google OAuth (`idToken` audience + `email_verified` enforcement), one-time Moroccan WhatsApp OTP (Meta Cloud API / Twilio fallback), rotating refresh tokens. |
| **Barter Listings** | Pre-publication moderation queue, bilingual FR/AR titles & descriptions, PostgreSQL `to_tsvector` full-text search, smart matching (*double coincidence of wants*), similar listings, neighborhood coordinates. |
| **Multi-Item Offers** | Atomic multi-item barter proposals, optional cash adjustment toggle (*soulte*), counter-offers, owner cancellation, transactional double-booking prevention. |
| **3-Way Barter Cycles** | Directed graph discovery (`A → B → C → A`), rotation-invariant deduplication keys, barycentric Moroccan Safe Zone hub selection, group chat, mandatory 3-party HMAC QR completion. |
| **Meetings & QR Trust** | Equidistant Safe Zone recommendations, signed dual-QR verification, automated 2-hour expiry cron job, public masked certificate verification (`TRC-XXXXXXXX`), blind mutual reviews (7-day auto-reveal), unified trust score (`0–100`) & CO₂/waste ecological impact. |
| **Admin & Observability** | Role-verified back-office API, immutable admin audit logs, SQL-aggregated dashboard KPIs, pre-publication review queue, rate-limited client crash telemetry (`POST /health/client-crash`, admin-only inspection). |

---

## Security Highlights

- **Strict JWT & RBAC**: Enforces `ignoreExpiration: false`, live PostgreSQL checks of `is_active` and `role` on every authenticated request (`JwtStrategy`, `AdminGuard`), and immediate refresh-token revocation on suspension or password reset.
- **Hardened OTP**: Cryptographically secure 6-digit codes (`crypto.randomInt`), single canonical storage key (no replay), 5-attempt lockout, constant-time comparison (`crypto.timingSafeEqual`), zero hardcoded bypass codes, and zero OTP logging in production.
- **PII & QR Isolation**: `User.passwordHash` uses `select: false`; all public and participant responses strip sensitive fields (`security.util.ts`) and expose only the caller's own `myQrPayload`.
- **SSRF & File Confinement**: DNS-resolved private/loopback IP blocking (`assertSafeRemoteUrl`) for remote image inspection, authenticated uploads with ownership checks, and `resolveSafePathUnder` against path traversal.
- **Distributed Rate Limiting**: Express `trust proxy` + `req.ip` sliding-window guard (`RateLimitGuard`) backed by optional Redis sorted sets with automatic in-memory fallback.

See [`docs/SECURITY.md`](./docs/SECURITY.md) for the complete threat model and production checklist.

---

## Quick Start

### Prerequisites

- **Node.js** `>= 22.x`
- **PostgreSQL** `16+`
- *(Optional)* **Redis** `7+` for multi-replica rate limiting & OTP state

### Local Setup

```bash
# 1. Install dependencies
npm ci --legacy-peer-deps

# 2. Configure environment variables
cp .env.example .env
# Edit .env with your PostgreSQL credentials, JWT_SECRET, QR_SECRET, and ADMIN_* values

# 3. Run database migrations
npm run migration:run

# 4. (Optional) Seed Moroccan cities and demo catalog
npm run seed

# 5. Start in watch mode
npm run start:dev
```

The API listens on `http://localhost:3000`. Set `ENABLE_SWAGGER=true` in development to expose OpenAPI documentation at `http://localhost:3000/api`.

---

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `PORT` | No | `3000` | HTTP server listening port. |
| `NODE_ENV` | Prod | `development` | Set to `production` to enforce strict secrets, HSTS, and redaction. |
| `DB_HOST` / `DB_PORT` / `DB_USERNAME` / `DB_PASSWORD` / `DB_NAME` | Yes* | — | PostgreSQL connection parameters (`DATABASE_URL` also supported). |
| `JWT_SECRET` | **Prod** | Dev fallback | Secret key (`>= 16 chars`, non-default) for signing JWTs. |
| `QR_SECRET` | **Prod** | `JWT_SECRET` | Dedicated HMAC-SHA256 secret (`>= 16 chars`) for QR payloads. |
| `CORS_ORIGINS` | **Prod** | Localhost + GH Pages | Comma-separated allowlist of web origins for REST and Socket.IO. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Optional | — | Optional bootstrap super-admin credentials (or promote a DB user to `role = 'admin'`). |
| `REDIS_URL` / `REDIS_HOST` | Optional | In-memory | External Redis endpoint enabling distributed rate limiting & OTP storage. |
| `GEMINI_API_KEY` | Optional | Keyword guard | Google Gemini key for multimodal moderation, photo autofill, and FR/AR translation. |
| `WHATSAPP_PHONE_NUMBER_ID` / `WHATSAPP_ACCESS_TOKEN` | Optional | Dev log | Meta WhatsApp Cloud API credentials for OTP delivery. |
| `GOOGLE_CLIENT_ID` | Optional | Project default | Comma-separated Google OAuth Client IDs allowed for `idToken` audience checks. |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Optional | Disabled | Stringified Firebase service account JSON for FCM v1 push notifications. |
| `ENABLE_SWAGGER` | No | `false` | Explicitly enable `/api` Swagger UI (`false` recommended in production). |
| `RUN_MIGRATIONS` | No | `false` | When `true` in Docker, runs compiled migrations before starting the server. |

---

## Database & Migrations

TypeORM `synchronize` is disabled in production. Schema evolution is managed through versioned migrations in `src/database/migrations/`:

```bash
npm run migration:run
```

Included migrations establish core tables, foreign keys, composite query indexes (`listings`, `offers`, `meetings`, `messages`, `notifications`, `reports`, `audit_logs`), and a PostgreSQL GIN index for bilingual full-text search.

---

## Quality Gates & Testing

```bash
# TypeScript production build
npm run build

# Static analysis (oxlint)
npm run lint

# Unit test suite (NestJS 12 ESM)
NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand

# End-to-end integration tests (requires PostgreSQL)
NODE_OPTIONS=--experimental-vm-modules npm run test:e2e
```

---

## Docker & Deployment

The multi-stage [`Dockerfile`](./Dockerfile) runs as non-root UID `1000` with a built-in `/health` `HEALTHCHECK` and optional startup migration execution:

```bash
docker build -t trocly-api .
docker run -p 3000:3000 \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgres://user:pass@host:5432/trocly_db" \
  -e JWT_SECRET="<strong-random-32+-chars>" \
  -e QR_SECRET="<strong-random-32+-chars>" \
  -e RUN_MIGRATIONS=true \
  trocly-api
```

CI/CD (`.github/workflows/ci.yml`) validates `oxlint`, `nest build`, Jest unit tests, and PostgreSQL 16 migration execution on every push and pull request.

---

## Technical Documentation

- [Architecture & Concurrency Guide](./docs/ARCHITECTURE.md)
- [Security Architecture & Threat Model](./docs/SECURITY.md)
- [REST & WebSocket API Reference](./docs/API_REFERENCE.md)

## Related Repositories

- **Mobile App (Flutter)**: [`trocly_mobile`](https://github.com/DandaneRida/trocly_mobile)
- **Admin Dashboard (React)**: [`trocly_admin`](https://github.com/lhassanoubihi/trocly_admin)
