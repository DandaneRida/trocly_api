# Trocly API — REST & WebSocket Reference

Base URL (production): `https://troclyapi-production.up.railway.app`
Authentication header for protected routes: `Authorization: Bearer <accessToken>`

---

## 1. Authentication (`/auth`)

| Method | Endpoint | Auth | Rate Limit | Description |
| :--- | :--- | :---: | :---: | :--- |
| `POST` | `/auth/register` | Public | Rate-limited | Register with email, password, name, city, and Moroccan WhatsApp (triggers 1-time OTP). |
| `POST` | `/auth/login` | Public | Rate-limited | Authenticate with email + password (instant login once WhatsApp verified). |
| `POST` | `/auth/google` | Public | Rate-limited | 1-click Google OAuth login (`idToken` / `accessToken` verified against `GOOGLE_CLIENT_ID`). |
| `POST` | `/auth/send-otp` | Public | Strict | Dispatch a 6-digit OTP via Meta WhatsApp Cloud API. |
| `POST` | `/auth/verify-otp` | Public | Strict | Verify 6-digit OTP (5-attempt lockout) and issue JWT + refresh token. |
| `POST` | `/auth/complete-profile` | Onboarding JWT | Standard | Finalize display name and city for first-time OTP signups. |
| `POST` | `/auth/forgot-password` | Public | Strict | Send password-reset OTP to account's verified WhatsApp number. |
| `POST` | `/auth/reset-password` | Public | Strict | Verify reset OTP, update `scrypt` password hash, and revoke all refresh tokens. |
| `POST` | `/auth/refresh` | Public | Standard | Rotate refresh token and obtain a new access token. |
| `POST` | `/auth/logout` | Public | Standard | Revoke active refresh token. |
| `GET` | `/auth/me` | JWT | Standard | Return authenticated user's profile (`sanitizeUser`). |

---

## 2. Listings & Discovery (`/listings`, `/cities`, `/favorites`, `/wishlists`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :---: | :--- |
| `GET` | `/cities` | Public | List supported Moroccan cities with coordinates. |
| `GET` | `/listings` | Optional JWT | Paginated active catalog (`cityId`, `category`, `condition`, `search`, `page`, `limit`); excludes blocked users symmetrically when authenticated. |
| `GET` | `/listings/meta/categories` | Public | Distinct active categories (`SELECT DISTINCT`). |
| `GET` | `/listings/meta/conditions` | Public | Distinct active item conditions. |
| `GET` | `/listings/user/my-listings` | JWT | Caller's own listings across all statuses. |
| `GET` | `/listings/matches` | JWT | Smart barter recommendations (*double coincidence of wants*). |
| `GET` | `/listings/:id/similar` | Public | Similar active items in matching category/city. |
| `GET` | `/listings/:id` | Optional JWT | Single listing detail (non-active listings restricted to owner or admin). |
| `POST` | `/listings` | JWT | Create listing (`CreateListingDto`) entering pre-publication review. |
| `PATCH` | `/listings/:id` | JWT | Update owner's listing (`UpdateListingDto`, blocked if `exchanged`). |
| `PATCH` | `/listings/:id/status` | JWT | Owner status change (`active <-> archived` only; cannot self-approve or forge `exchanged`). |
| `DELETE` | `/listings/:id` | JWT | Permanently delete owner's listing. |
| `POST` | `/listings/ai-suggest` | JWT (`15/min`) | Suggest category, bilingual description, and barter wish ideas from title. |
| `POST` | `/listings/ai-autofill` | JWT (`10/min`) | Analyze base64 photo via Gemini Vision to prefill listing fields. |
| `POST` | `/listings/moderate-preview` | JWT (`15/min`) | Run text or SSRF-hardened image moderation preview. |
| `GET/POST/DELETE` | `/favorites`, `/favorites/:listingId` | JWT | Manage personal favorite listings. |
| `GET/POST/DELETE` | `/wishlists/me`, `/wishlists`, `/wishlists/:id`, `/wishlists/recommendations` | JWT | Manage barter wishlist alerts and matched recommendations. |

---

## 3. Offers, Meetings & 3-Way Cycles (`/offers`, `/meetings`, `/cycles`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :---: | :--- |
| `POST` | `/offers` | JWT | Create multi-item barter proposal (`CreateOfferDto`). |
| `GET` | `/offers/user/received` / `sent` / `history` | JWT | List caller's barter proposals. |
| `GET` | `/offers/:id` | JWT | Inspect offer details (participants or admin only). |
| `PATCH` | `/offers/:id/accept` / `reject` / `cancel` | JWT | Transactional offer state transitions with row locking. |
| `POST` | `/offers/:id/counter` | JWT | Submit a transactional counter-offer (`CreateCounterOfferDto`). |
| `GET` | `/meetings/optimal-point` | JWT | Compute equidistant Moroccan Safe Zone recommendations for an active offer. |
| `POST` | `/meetings` | JWT | Propose a handover meeting (validates offer ownership, blocks, and date window). |
| `GET` | `/meetings/my-meetings`, `/meetings/offer/:offerId`, `/meetings/:id` | JWT | Fetch meetings sanitized with participant's own `myQrPayload` only. |
| `POST` | `/meetings/:id/accept` / `cancel` | JWT | Accept (generates dual HMAC-SHA256 QR payloads) or cancel a meeting. |
| `POST` | `/meetings/qr/scan` | JWT | Submit scanned partner QR payload; completes exchange atomically on 2nd scan. |
| `GET` | `/meetings/verify/:ref` | Public | Verify a `TRC-XXXXXXXX` swap certificate (returns masked participant names & Safe Zone). |
| `GET/POST/PATCH` | `/cycles/discover`, `/cycles/my`, `/cycles/propose`, `/cycles/:id/accept`, `/cycles/:id/reject`, `/cycles/:id/qr`, `/cycles/:id/scan-qr`, `/cycles/:id/messages` | JWT | Full 3-way barter cycle orchestration (`A → B → C → A`). |

---

## 4. Messaging, Reviews, Users, Upload & Notifications

- **Messages**: `GET /messages/conversations`, `GET /messages/offer/:offerId`, `POST /messages/offer/:offerId`, `PATCH /messages/offer/:offerId/read`, `GET /messages/unread-count`.
- **Socket.IO (`/chat`)**:
  - Client → Server: `join-offer`, `leave-offer`, `send-message`, `typing`, `mark-read`.
  - Server → Client: `new-message`, `user-typing`, `messages-read`, `meeting-updated` (per-user sanitized), `cycle-updated`, `error`.
- **Reviews**: `POST /reviews` (`CreateReviewDto`, integer `1..5`), `GET /reviews/user/:userId/stats`, `GET /reviews/user/:userId/received`, `GET /reviews/meeting/:meetingId`.
- **Users**: `PATCH /users/me` (`UpdateProfileDto`), `GET /users/:id/public-profile`, `GET /users/me/blocked`, `POST/DELETE /users/:id/block`.
- **Upload**: `POST /upload/image` (JWT, Sharp WebP optimization), `DELETE /upload/image/:filename` (JWT, owner-only, path-confined).
- **Notifications & Reports**: `GET /notifications`, `GET /notifications/unread-count`, `PATCH /notifications/:id/read`, `PATCH /notifications/read-all`, `POST /notifications/device-token`, `POST /reports`.

---

## 5. Administration & Health (`/admin`, `/health`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :---: | :--- |
| `POST` | `/admin/login` | Public (`5/min`) | Administrator login (DB `role = 'admin'` or env super-admin). |
| `GET` | `/admin/dashboard`, `/admin/categories`, `/admin/top-users`, `/admin/ai-cycles`, `/admin/audit-logs`, `/admin/system-health` | JWT + `AdminGuard` | Aggregated platform KPIs, moderation queues, audit history, and live telemetry. |
| `GET/POST/PATCH/DELETE` | `/admin/listings*`, `/admin/users*`, `/admin/reports*`, `/admin/exchanges` | JWT + `AdminGuard` | Full moderation, bilingual batch translation, and member management. |
| `GET` | `/`, `/health` | Public | Liveness and uptime health checks. |
| `POST` | `/health/client-crash` | Public (`15/min`) | Record structured client crash telemetry (50-entry ring buffer). |
| `GET` | `/health/client-crashes` | JWT + `AdminGuard` | Retrieve stored client crash reports (admin-only). |
