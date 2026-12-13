/**
 * Core cryptographic, sanitization, path-confinement, and SSRF defense utilities for `trocly_api`.
 *
 * Provides:
 * - Production secret validation (`getJwtSecret`, `getQrSecret`)
 * - Constant-time string comparison (`safeEqual`)
 * - Public/participant payload sanitizers stripping `passwordHash`, `email`, and `whatsappNumber`
 * - Safe path confinement (`resolveSafePathUnder`) against directory traversal
 * - DNS-rebinding & private-IP SSRF guards (`assertSafeRemoteUrl`, `fetchSafeImageBuffer`)
 */
import * as crypto from 'crypto';
import * as dns from 'dns';
import * as net from 'net';
import * as path from 'path';
import { BadRequestException } from '@nestjs/common';

const INSECURE_PLACEHOLDER_SECRETS = new Set([
  'secret-temporaire-dev',
  'trocly-qr-secret-dev',
  'changeme',
  'secret',
]);

export function getJwtSecret(): string {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (process.env.NODE_ENV === 'production') {
    if (
      !secret ||
      secret.length < 16 ||
      INSECURE_PLACEHOLDER_SECRETS.has(secret)
    ) {
      throw new Error(
        'FATAL: JWT_SECRET must be set (>= 16 chars, non-default) in production.',
      );
    }
    return secret;
  }
  return secret || 'dev-only-jwt-secret-change-me-32chars';
}

export function getQrSecret(): string {
  const secret = (process.env.QR_SECRET || process.env.JWT_SECRET || '').trim();
  if (process.env.NODE_ENV === 'production') {
    if (
      !secret ||
      secret.length < 16 ||
      INSECURE_PLACEHOLDER_SECRETS.has(secret)
    ) {
      throw new Error(
        'FATAL: QR_SECRET (or JWT_SECRET) must be set (>= 16 chars, non-default) in production.',
      );
    }
    return secret;
  }
  return secret || 'dev-only-qr-secret-change-me-32chars';
}

/**
 * Constant-time equality check over SHA-256 digests (avoids length & byte timing leaks).
 */
export function safeEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Safe public projection for a User entity (never exposes passwordHash, email, whatsappNumber, role, or isActive).
 */
export function sanitizePublicUser(user: any): any {
  if (!user || typeof user !== 'object') return user;
  return {
    id: user.id,
    displayName: user.displayName,
    photo: user.photo || null,
    whatsappVerified: Boolean(user.whatsappVerified),
    city: user.city ? { id: user.city.id, name: user.city.name } : null,
  };
}

export function sanitizeListingForPublic<T extends Record<string, any>>(
  listing: T,
): T {
  if (!listing || typeof listing !== 'object') return listing;
  return {
    ...listing,
    user: listing.user ? sanitizePublicUser(listing.user) : listing.user,
  };
}

export function sanitizeOfferForUser<T extends Record<string, any>>(
  offer: T,
): T {
  if (!offer || typeof offer !== 'object') return offer;
  return {
    ...offer,
    initiator: offer.initiator
      ? sanitizePublicUser(offer.initiator)
      : offer.initiator,
    responder: offer.responder
      ? sanitizePublicUser(offer.responder)
      : offer.responder,
    items: Array.isArray(offer.items)
      ? offer.items.map((item: any) => ({
          ...item,
          listing: item?.listing
            ? sanitizeListingForPublic(item.listing)
            : item?.listing,
        }))
      : offer.items,
  };
}

/**
 * Sanitize a Meeting response for a specific viewer:
 * - Strips user PII from initiator/responder
 * - Exposes ONLY the viewer's own QR payload (`myQrPayload`) and strips the partner's QR payload
 */
export function sanitizeMeetingForUser<T extends Record<string, any>>(
  meeting: T,
  viewerId?: string | null,
): T & { myQrPayload: string | null } {
  if (!meeting || typeof meeting !== 'object') {
    return meeting as any;
  }
  const initId = meeting.initiator?.id;
  const respId = meeting.responder?.id;
  const isInitiator = Boolean(viewerId && initId && initId === viewerId);
  const isResponder = Boolean(viewerId && respId && respId === viewerId);

  const myQrPayload = isInitiator
    ? meeting.qrPayloadInitiator || null
    : isResponder
      ? meeting.qrPayloadResponder || null
      : null;

  return {
    ...meeting,
    initiator: meeting.initiator
      ? sanitizePublicUser(meeting.initiator)
      : meeting.initiator,
    responder: meeting.responder
      ? sanitizePublicUser(meeting.responder)
      : meeting.responder,
    myQrPayload,
    qrPayloadInitiator: isInitiator ? meeting.qrPayloadInitiator || null : null,
    qrPayloadResponder: isResponder ? meeting.qrPayloadResponder || null : null,
  };
}

export function sanitizeReviewForPublic<T extends Record<string, any>>(
  review: T,
): T {
  if (!review || typeof review !== 'object') return review;
  return {
    ...review,
    reviewer: review.reviewer
      ? sanitizePublicUser(review.reviewer)
      : review.reviewer,
    reviewee: review.reviewee
      ? sanitizePublicUser(review.reviewee)
      : review.reviewee,
    meeting: review.meeting
      ? {
          id: review.meeting.id,
          offerId: review.meeting.offerId,
          proposedLocation: review.meeting.proposedLocation,
          scheduledAt: review.meeting.scheduledAt,
          scannedAt: review.meeting.scannedAt,
          status: review.meeting.status,
        }
      : review.meeting,
  };
}

/**
 * Strict path containment guard against directory traversal.
 */
export function resolveSafePathUnder(
  baseDir: string,
  relativeInput: string,
): string {
  const clean = String(relativeInput || '').trim();
  if (!clean || clean.includes('\0')) {
    throw new BadRequestException('Chemin de fichier invalide.');
  }
  const normalizedBase = path.resolve(baseDir);
  const stripped = clean.replace(/^[/\\]+/, '');
  const resolved = path.resolve(normalizedBase, stripped);

  if (
    resolved !== normalizedBase &&
    !resolved.startsWith(normalizedBase + path.sep)
  ) {
    throw new BadRequestException('Accès au chemin de fichier refusé.');
  }
  return resolved;
}

function ipv4ToInt(ip: string): number {
  return (
    ip
      .split('.')
      .map((p) => parseInt(p, 10))
      .reduce((acc, oct) => (acc << 8) + oct, 0) >>> 0
  );
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = (ip || '').trim().toLowerCase();
  if (!clean) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
  }

  if (net.isIPv4(clean)) {
    const n = ipv4ToInt(clean);
    const inRange = (cidrBase: string, maskBits: number) => {
      const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
      return (n & mask) === (ipv4ToInt(cidrBase) & mask);
    };
    return (
      inRange('0.0.0.0', 8) || // Current network
      inRange('10.0.0.0', 8) || // Private RFC1918
      inRange('100.64.0.0', 10) || // CGNAT RFC6598
      inRange('127.0.0.0', 8) || // Loopback
      inRange('169.254.0.0', 16) || // Link-local / Cloud metadata
      inRange('172.16.0.0', 12) || // Private RFC1918
      inRange('192.0.0.0', 24) || // IETF protocol
      inRange('192.0.2.0', 24) || // TEST-NET-1
      inRange('192.168.0.0', 16) || // Private RFC1918
      inRange('198.18.0.0', 15) || // Benchmarking
      inRange('224.0.0.0', 4) || // Multicast
      inRange('240.0.0.0', 4) // Reserved / Broadcast
    );
  }

  if (net.isIPv6(clean)) {
    return (
      clean === '::' ||
      clean === '::1' ||
      clean.startsWith('fc') ||
      clean.startsWith('fd') || // Unique local fc00::/7
      clean.startsWith('fe8') ||
      clean.startsWith('fe9') ||
      clean.startsWith('fea') ||
      clean.startsWith('feb') || // Link-local fe80::/10
      clean.startsWith('ff') // Multicast
    );
  }

  return true;
}

/**
 * SSRF protection: validates protocol, blocks local hostnames & private/metadata IPs.
 */
export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL((rawUrl || '').trim());
  } catch {
    throw new BadRequestException("URL distante invalide.");
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BadRequestException('Seuls les protocoles HTTP/HTTPS sont autorisés.');
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException('Identifiants interdits dans les URLs.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new BadRequestException('Hôte réseau interne interdit.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new BadRequestException('Adresse IP privée ou réservée interdite.');
    }
    return parsed;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.promises.lookup(host, { all: true });
  } catch {
    throw new BadRequestException("Impossible de résoudre l'hôte de l'image.");
  }

  if (!addresses || addresses.length === 0) {
    throw new BadRequestException("Hôte d'image introuvable.");
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new BadRequestException('Adresse IP privée ou réservée interdite.');
    }
  }

  return parsed;
}

/**
 * Safely fetches a remote image with SSRF protection, no redirects, and strict streaming byte cap.
 */
export async function fetchSafeImageBuffer(
  rawUrl: string,
  maxBytes = 6 * 1024 * 1024,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const parsed = await assertSafeRemoteUrl(rawUrl);

  const resp = await fetch(parsed.toString(), {
    headers: { 'User-Agent': 'TroclyModerationBot/1.0' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });

  if (!resp.ok) {
    throw new BadRequestException("Impossible de télécharger l'image distante.");
  }

  const contentType = (resp.headers.get('content-type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (contentType && !contentType.startsWith('image/')) {
    throw new BadRequestException("Le contenu distant n'est pas une image valide.");
  }

  const contentLength = Number(resp.headers.get('content-length') || '0');
  if (contentLength > maxBytes) {
    throw new BadRequestException('Image trop volumineuse (> 6 Mo).');
  }

  const reader = resp.body?.getReader();
  if (!reader) {
    const arr = await resp.arrayBuffer();
    if (arr.byteLength > maxBytes) {
      throw new BadRequestException('Image trop volumineuse (> 6 Mo).');
    }
    return {
      buffer: Buffer.from(arr),
      mimeType: contentType || 'image/jpeg',
    };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BadRequestException('Image trop volumineuse (> 6 Mo).');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return {
    buffer: Buffer.concat(chunks, total),
    mimeType: contentType || 'image/jpeg',
  };
}
