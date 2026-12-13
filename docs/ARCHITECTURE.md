# Trocly API — Technical Architecture

This document describes the modular structure, persistence strategy, concurrency guarantees, real-time messaging architecture, and horizontal scaling design of `trocly_api`.

---

## 1. Module Topology

`trocly_api` follows a domain-oriented NestJS 12 modular architecture with a single `@Global()` `CommonModule` sharing stateless and connection-pooled infrastructure services.

```text
src/
├── admin/          # Back-office KPIs, pre-publication review, user CRUD, audit logs
├── auth/           # Email/password, Google OAuth, WhatsApp OTP, JWT + refresh tokens, AdminGuard
├── cities/         # Moroccan city reference catalog
├── common/         # Global CommonModule: RedisService, ContentModerationService,
│   ├── dto/        # Shared class-validator DTOs
│   ├── filters/    # GlobalExceptionFilter (PostgreSQL & HTTP error normalization)
│   ├── guards/     # RateLimitGuard (Redis sliding-window + memory fallback)
│   └── *.util.ts   # security.util, morocco.util, trust-score.util
├── cycles/         # 3-way barter graph engine (A -> B -> C -> A) & 3-party QR handshake
├── database/       # TypeORM configuration & versioned SQL migrations
├── favorites/      # User listing bookmarks
├── health/         # Liveness probes & bounded client crash telemetry
├── listings/       # Catalog CRUD, GIN full-text search, smart matches, AI autofill/suggest
├── meetings/       # Safe Zone equidistant engine, dual-QR validation, expiry cron
├── messages/       # Persistent PostgreSQL chat & Socket.IO ChatGateway
├── notifications/  # Persistent in-app notifications & FCM v1 dispatch
├── offers/         # Multi-item barter offers, counter-offers, transactional acceptance
├── reports/        # Abuse reports & admin enforcement (suspend/archive)
├── reviews/        # Blind mutual reviews (7-day reveal) & unified trust score
├── upload/         # Authenticated Sharp WebP processing + Cloudinary/local storage
├── users/          # User entity, ProfileService, blocking, unified trust-score.ts
└── wishlists/      # Barter wishlists & automated match alerts
```

---

## 2. Concurrency & Transactional Integrity

Several barter workflows mutate shared inventory across multiple concurrent users. `trocly_api` enforces consistency inside PostgreSQL transactions using row-level locks (`SELECT ... FOR UPDATE` via TypeORM `pessimistic_write`):

1. **Offer Acceptance (`OffersService.acceptOffer`)**:
   - Acquires `pessimistic_write` locks on the offer and every involved listing (`targetListing` + `offeringItems`) in deterministic order.
   - Verifies all listings are still `ACTIVE` and no conflicting accepted offer already reserves them.
   - Transitions the offer to `ACCEPTED` atomically.
2. **Double-Scan QR Completion (`MeetingsService.scanQRCode`)**:
   - Verifies HMAC-SHA256 signature in constant time (`safeEqual`) and rejects self-scans.
   - Locks the meeting row inside a transaction, records the scanner's timestamp, and upon receiving the second distinct scan:
     - Marks the meeting `VALIDATED`.
     - Marks all exchanged listings `EXCHANGED`.
     - Automatically cancels competing pending/accepted offers and open meetings referencing those listings.
3. **Blind Mutual Reviews (`ReviewsService.createReview`)**:
   - Locks the `Meeting` row before inserting a review so concurrent submissions by both participants reliably trigger mutual reveal (`isRevealed = true`) and transition the meeting to `COMPLETED`.
4. **Safe Cascading User Deletion (`AdminService.deleteUser`)**:
   - Executes inside a transaction using PostgreSQL `SAVEPOINT` / `ROLLBACK TO SAVEPOINT` guards around optional dependency tables so a missing legacy table never aborts the transaction with SQLSTATE `25P02`.

---

## 3. 3-Way Barter Cycle Engine (`CyclesService`)

When a direct 2-party trade is impossible (User A wants B's item, B wants C's item, C wants A's item), `CyclesService` constructs a directed compatibility graph from active listings and user wishlists:

- **Deduplication**: Rotations `(A, B, C)`, `(B, C, A)`, and `(C, A, B)` normalize to the lexicographically smallest canonical key (`buildCanonicalCycleKey`), preventing duplicate cycle records while distinguishing reverse orientation `(A, C, B)`.
- **Hub Selection**: Computes the geographic barycenter of the three participants' Moroccan cities and selects the nearest curated Safe Zone hub (`MOROCCAN_SAFE_HUBS`).
- **Completion Invariant**: Transitioning a cycle to `completed` strictly requires HMAC-SHA256 QR verification from all 3 distinct participants (`scanCycleQr`).

---

## 4. Real-Time Architecture (`ChatGateway`)

- **Namespace**: `/chat` over Socket.IO.
- **Authentication**: JWT must be supplied via `socket.handshake.auth.token` or `Authorization: Bearer ...` header (query-string tokens are rejected to prevent URL/proxy log leakage). Expiration is strictly enforced.
- **Room Topology**:
  - Personal room `user:<userId>` for targeted meeting updates and alerts.
  - Negotiation room `offer:<offerId>` gated by offer participant verification on `join-offer`, `leave-offer`, and `typing`.
- **Sanitized Fan-out**: `emitMeetingUpdated` dispatches distinct payloads to `user:<initiatorId>` and `user:<responderId>` so each participant only ever receives their own `myQrPayload`.
- **Durability**: Chat messages are persisted in PostgreSQL (`messages` table) with batched SQL unread-count aggregation (`GROUP BY offer_id`).

---

## 5. Horizontal Scaling with Redis (`RedisService`)

`RedisService` (backed by `ioredis`) activates automatically whenever `REDIS_URL`, `BULL_REDIS_URL`, a non-local `REDIS_HOST`, or `REDIS_ENABLED=true` is configured:

- **Rate Limiting**: `RateLimitGuard` uses atomic Redis Sorted Set pipelines (`ZREMRANGEBYSCORE`, `ZCARD`, `ZADD`, `PEXPIRE`) across both IP and normalized phone buckets.
- **OTP State**: `AuthService` stores OTP codes and attempt counters in Redis with millisecond TTLs.
- **Graceful Degradation**: If Redis is omitted (single-node dev/test) or temporarily unreachable, both subsystems transparently fall back to bounded in-memory stores without crashing application startup.

---

## 6. Database Performance & Indexing

Migration `1795620000002-SecurityPerformanceAndIndexes.ts` creates targeted indexes aligned with hot query paths:

- `listings`: composite `(status, city_id, created_at DESC)`, `(user_id, status)`, and a PostgreSQL GIN index on `to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(title_ar,'') || ' ' || coalesce(description,'') || ' ' || coalesce(description_ar,''))`.
- `offers`, `meetings`, `messages`, `notifications`, `reports`, `admin_audit_logs`: participant, status, and chronological indexes eliminating full-table scans.
- `CycleOffer`: removed 6 eager-loaded relations (`eager: false`) to prevent unnecessary multi-table joins on list queries.
- `AdminService`: dashboard KPIs, user counts, and category distributions run parallel SQL aggregations instead of loading full tables into Node memory.
