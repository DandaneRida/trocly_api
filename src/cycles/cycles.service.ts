import {
  Injectable,
  OnModuleInit,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  Inject,
  Optional,
  forwardRef,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { CycleOffer } from './cycle-offer.entity';
import { getQrSecret, safeEqual } from '../common/security.util';
import { Listing, ListingStatus } from '../listings/listing.entity';
import { User } from '../users/user.entity';
import { Wishlist } from '../wishlists/wishlist.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification.entity';
import { ChatGateway } from '../messages/chat.gateway';

export interface SafeHub {
  name: string;
  city: string;
  lat: number;
  lng: number;
}

const MOROCCAN_SAFE_HUBS: SafeHub[] = [
  { name: 'Gare ONCF Meknès Al Amir', city: 'Meknès', lat: 33.8973, lng: -5.5319 },
  { name: 'Campus ENSAM Meknès — Marjane', city: 'Meknès', lat: 33.8581, lng: -5.5738 },
  { name: 'Borj Fez Mall — Place publique', city: 'Fès', lat: 34.0398, lng: -4.9998 },
  { name: 'Gare ONCF Aïn Taoujdate (Mi-chemin Meknès-Fès)', city: 'Aïn Taoujdate', lat: 33.9381, lng: -5.2186 },
  { name: 'Gare Rabat-Agdal — Parvis central', city: 'Rabat', lat: 34.0018, lng: -6.8561 },
  { name: 'Gare TGV Casa-Voyageurs', city: 'Casablanca', lat: 33.5898, lng: -7.5902 },
  { name: 'Morocco Mall — Entrée principale', city: 'Casablanca', lat: 33.5761, lng: -7.7073 },
  { name: 'Gare ONCF Kénitra TGV', city: 'Kénitra', lat: 34.2541, lng: -6.5783 },
  { name: 'Gare ONCF Marrakech — Guéliz', city: 'Marrakech', lat: 31.6305, lng: -8.0189 },
  { name: 'Tanger City Mall — Gare TGV', city: 'Tanger', lat: 35.7768, lng: -5.7866 },
  { name: 'Souk El Had — Porte 6 (Sécurisée)', city: 'Agadir', lat: 30.4158, lng: -9.5882 },
  { name: 'Gare ONCF Oujda Centre', city: 'Oujda', lat: 34.6814, lng: -1.9186 },
];

const CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  'meknès': { lat: 33.8935, lng: -5.5473 },
  'meknes': { lat: 33.8935, lng: -5.5473 },
  'fès': { lat: 34.0331, lng: -5.0003 },
  'fes': { lat: 34.0331, lng: -5.0003 },
  'rabat': { lat: 34.0209, lng: -6.8416 },
  'casablanca': { lat: 33.5731, lng: -7.5898 },
  'marrakech': { lat: 31.6295, lng: -7.9811 },
  'tanger': { lat: 35.7595, lng: -5.834 },
  'agadir': { lat: 30.4278, lng: -9.5981 },
  'oujda': { lat: 34.6814, lng: -1.9086 },
  'kénitra': { lat: 34.261, lng: -6.5802 },
  'kenitra': { lat: 34.261, lng: -6.5802 },
  'tétouan': { lat: 35.5785, lng: -5.3684 },
  'tetouan': { lat: 35.5785, lng: -5.3684 },
};

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) *
          Math.cos((lat2 * Math.PI) / 180) *
          Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface DetectedCycleDto {
  cycleKey: string;
  existingCycleId: string | null;
  status: string;
  matchScore: number;
  isViewerParticipant: boolean;
  explanationFr: string;
  explanationAr: string;
  suggestedMeetingPoint: {
    name: string;
    city: string;
    lat: number;
    lng: number;
  };
  stepA: any;
  stepB: any;
  stepC: any;
}

/**
 * Discovers and orchestrates 3-way barter cycles (`A -> B -> C -> A`) using a directed
 * wishlist/listing compatibility graph and barycentric Moroccan Safe Zone hub selection.
 *
 * Security Invariants:
 * - Directed cycles are deduplicated via rotation-invariant canonical keys (`buildCanonicalCycleKey`).
 * - Completion requires cryptographic HMAC-SHA256 QR verification from all 3 distinct participants;
 *   unilateral completion is explicitly forbidden.
 */
@Injectable()
export class CyclesService implements OnModuleInit {
  private readonly logger = new Logger(CyclesService.name);

  constructor(
    @InjectRepository(CycleOffer) private cycleRepo: Repository<CycleOffer>,
    @InjectRepository(Listing) private listingRepo: Repository<Listing>,
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Wishlist) private wishlistRepo: Repository<Wishlist>,
    @Optional() private dataSource?: DataSource,
    @Optional() private notificationsService?: NotificationsService,
    @Optional()
    @Inject(forwardRef(() => ChatGateway))
    private chatGateway?: ChatGateway,
  ) {}

  async onModuleInit() {
    if (!this.dataSource) return;
    try {
      await this.dataSource.query(`
        CREATE TABLE IF NOT EXISTS cycle_offers (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          cycle_key varchar(140) UNIQUE NOT NULL,
          user_a_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          listing_a_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
          user_b_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          listing_b_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
          user_c_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          listing_c_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
          accepted_by_a boolean NOT NULL DEFAULT false,
          accepted_by_b boolean NOT NULL DEFAULT false,
          accepted_by_c boolean NOT NULL DEFAULT false,
          status varchar(32) NOT NULL DEFAULT 'proposed',
          match_score int NOT NULL DEFAULT 85,
          suggested_meeting_point jsonb,
          messages jsonb NOT NULL DEFAULT '[]'::jsonb,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_cycle_offers_users
          ON cycle_offers (user_a_id, user_b_id, user_c_id);
      `);
    } catch (err: any) {
      this.logger.warn(`cycle_offers schema guard warning: ${err?.message || err}`);
    }
  }

  /**
   * Canonical key for a directed 3-cycle (A -> B -> C -> A) invariant to cyclic rotation:
   * (A,B,C), (B,C,A), and (C,A,B) produce the SAME key, while reverse orientation (A,C,B) differs.
   */
  buildCanonicalCycleKey(idA: string, idB: string, idC: string): string {
    const rotations = [
      `${idA}:${idB}:${idC}`,
      `${idB}:${idC}:${idA}`,
      `${idC}:${idA}:${idB}`,
    ];
    rotations.sort();
    return rotations[0];
  }

  private computeBarycenterHub(cities: string[]) {
    const pts = cities
      .map((c) => CITY_COORDS[(c || '').trim().toLowerCase()])
      .filter(Boolean);
    const centroid =
      pts.length > 0
        ? {
            lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length,
            lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length,
          }
        : { lat: 33.8935, lng: -5.5473 };

    let best = MOROCCAN_SAFE_HUBS[0];
    let bestDist = Infinity;
    for (const hub of MOROCCAN_SAFE_HUBS) {
      const d = haversineKm(centroid.lat, centroid.lng, hub.lat, hub.lng);
      if (d < bestDist) {
        bestDist = d;
        best = hub;
      }
    }
    return best;
  }

  private tokenize(text: string): string[] {
    return (text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9\u0600-\u06ff]+/)
      .filter((w) => w.length >= 3);
  }

  /**
   * Computes directed desire weight (0..100) for edge L_from -> L_to
   * ("Owner of L_from wants L_to").
   */
  scoreDirectedEdge(
    from: Listing,
    to: Listing,
    userWishTokens: Map<string, Set<string>>,
  ): { score: number; explicitMatch: boolean } {
    if (!from.user?.id || !to.user?.id || from.user.id === to.user.id) {
      return { score: 0, explicitMatch: false };
    }

    const fromVal = Math.max(Number(from.estimatedValue) || 200, 20);
    const toVal = Math.max(Number(to.estimatedValue) || 200, 20);
    const ratio = Math.min(fromVal, toVal) / Math.max(fromVal, toVal);
    if (ratio < 0.35) {
      return { score: 0, explicitMatch: false };
    }

    const listingWishes: string[] = Array.isArray(from.attributes?.wishes)
      ? from.attributes.wishes.map((w: any) => String(w || ''))
      : [];
    const wishTokens = new Set<string>([
      ...this.tokenize(listingWishes.join(' ')),
      ...(userWishTokens.get(from.user.id) || []),
    ]);

    const targetTokens = new Set<string>([
      ...this.tokenize(to.title || ''),
      ...this.tokenize(to.titleAr || ''),
      ...this.tokenize(to.category || ''),
      ...this.tokenize(to.description || ''),
    ]);

    let wishScore = 0;
    let explicitMatch = false;
    for (const wt of wishTokens) {
      for (const tt of targetTokens) {
        if (wt === tt || (wt.length >= 4 && (tt.includes(wt) || wt.includes(tt)))) {
          wishScore = 58;
          explicitMatch = true;
          break;
        }
      }
      if (explicitMatch) break;
    }

    if (!explicitMatch) {
      if (wishTokens.size === 0 && from.category !== to.category && ratio >= 0.55) {
        // Complementary barter openness when user left wishes open ("Ouvert aux propositions")
        wishScore = 34;
      } else if (ratio >= 0.65 && from.category !== to.category) {
        wishScore = 26;
      } else {
        return { score: 0, explicitMatch: false };
      }
    }

    const valueScore = Math.round(ratio * 24);
    const cityA = (from.city?.name || '').toLowerCase();
    const cityB = (to.city?.name || '').toLowerCase();
    const geoScore = cityA && cityA === cityB ? 18 : 9;

    return {
      score: Math.min(99, wishScore + valueScore + geoScore),
      explicitMatch,
    };
  }

  private formatListingNode(l: Listing) {
    return {
      listingId: l.id,
      title: l.title,
      titleAr: l.titleAr || null,
      category: l.category,
      condition: l.condition,
      city: l.city?.name || 'Meknès',
      photos: Array.isArray(l.photos) ? l.photos : [],
      wishes: Array.isArray(l.attributes?.wishes) ? l.attributes.wishes : [],
      userId: l.user?.id || '',
      userName: l.user?.displayName || 'Membre Trocly',
    };
  }

  /**
   * Detects elementary directed 3-cycles (A -> B -> C -> A) in the active listings graph!
   */
  async detectCyclesForUser(userId: string, limit = 12): Promise<DetectedCycleDto[]> {
    const activeListings = await this.listingRepo.find({
      where: { status: ListingStatus.ACTIVE },
      relations: { user: true, city: true },
      order: { createdAt: 'DESC' },
      take: 80,
    });

    if (activeListings.length < 3) return [];

    let allWishes: Wishlist[] = [];
    try {
      allWishes = await this.wishlistRepo.find({ take: 200 });
    } catch {}

    const userWishTokens = new Map<string, Set<string>>();
    for (const w of allWishes) {
      if (!w.userId) continue;
      if (!userWishTokens.has(w.userId)) userWishTokens.set(w.userId, new Set());
      const set = userWishTokens.get(w.userId)!;
      const kwStr = Array.isArray(w.keywords) ? w.keywords.join(' ') : '';
      for (const tok of this.tokenize(`${w.title || ''} ${kwStr} ${w.category || ''}`)) {
        set.add(tok);
      }
    }

    // Build adjacency list of strong directed edges
    const n = activeListings.length;
    const adj: Array<Array<{ toIdx: number; score: number; explicit: boolean }>> =
      Array.from({ length: n }, () => []);

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const edge = this.scoreDirectedEdge(
          activeListings[i],
          activeListings[j],
          userWishTokens,
        );
        if (edge.score >= 52) {
          adj[i].push({
            toIdx: j,
            score: edge.score,
            explicit: edge.explicitMatch,
          });
        }
      }
      // Keep top 12 outgoing edges per listing to stay O(V * d^2) ultra-fast (<5ms)
      adj[i].sort((a, b) => b.score - a.score);
      if (adj[i].length > 12) adj[i].length = 12;
    }

    const existingOffers = await this.cycleRepo.find({
      order: { createdAt: 'DESC' },
      take: 100,
    });
    const existingByKey = new Map<string, CycleOffer>();
    for (const co of existingOffers) {
      existingByKey.set(co.cycleKey, co);
    }

    const seenKeys = new Set<string>();
    const detected: DetectedCycleDto[] = [];

    for (let i = 0; i < n; i++) {
      const lA = activeListings[i];
      for (const eAB of adj[i]) {
        const j = eAB.toIdx;
        const lB = activeListings[j];
        if (lB.user?.id === lA.user?.id) continue;

        for (const eBC of adj[j]) {
          const k = eBC.toIdx;
          const lC = activeListings[k];
          if (
            lC.user?.id === lA.user?.id ||
            lC.user?.id === lB.user?.id
          ) {
            continue;
          }

          const eCA = adj[k].find((e) => e.toIdx === i);
          if (!eCA) continue;

          const key = this.buildCanonicalCycleKey(lA.id, lB.id, lC.id);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);

          // Rotate (A, B, C) so that if viewer is in the cycle, viewer is always A!
          let rot = [lA, lB, lC];
          if (lB.user?.id === userId) {
            rot = [lB, lC, lA];
          } else if (lC.user?.id === userId) {
            rot = [lC, lA, lB];
          }

          const [rA, rB, rC] = rot;
          const isViewer =
            rA.user?.id === userId ||
            rB.user?.id === userId ||
            rC.user?.id === userId;

          const explicitCount =
            (eAB.explicit ? 1 : 0) +
            (eBC.explicit ? 1 : 0) +
            (eCA.explicit ? 1 : 0);
          const avgScore = Math.min(
            99,
            Math.round((eAB.score + eBC.score + eCA.score) / 3) +
              explicitCount * 4,
          );

          const existing = existingByKey.get(key) || null;
          const hub = this.computeBarycenterHub([
            rA.city?.name || 'Meknès',
            rB.city?.name || 'Meknès',
            rC.city?.name || 'Meknès',
          ]);

          const nameA = rA.user?.displayName || 'Membre A';
          const nameB = rB.user?.displayName || 'Membre B';
          const nameC = rC.user?.displayName || 'Membre C';

          detected.push({
            cycleKey: key,
            existingCycleId: existing?.id || null,
            status: existing?.status || 'detected',
            matchScore: avgScore,
            isViewerParticipant: isViewer,
            explanationFr: `${nameA} donne « ${rA.title} » à ${nameC} · ${nameC} donne « ${rC.title} » à ${nameB} · ${nameB} donne « ${rB.title} » à ${nameA}`,
            explanationAr: `${nameA} يعطي « ${rA.titleAr || rA.title} » إلى ${nameC} · ${nameC} يعطي « ${rC.titleAr || rC.title} » إلى ${nameB} · ${nameB} يعطي « ${rB.titleAr || rB.title} » إلى ${nameA}`,
            suggestedMeetingPoint: hub,
            stepA: this.formatListingNode(rA),
            stepB: this.formatListingNode(rB),
            stepC: this.formatListingNode(rC),
          });
        }
      }
    }

    // Prioritize cycles where the logged-in user is directly one of the 3 participants!
    detected.sort((a, b) => {
      if (a.isViewerParticipant !== b.isViewerParticipant) {
        return a.isViewerParticipant ? -1 : 1;
      }
      return b.matchScore - a.matchScore;
    });

    return detected.slice(0, limit);
  }

  private serializeCycle(c: CycleOffer, viewerId?: string) {
    const hub =
      c.suggestedMeetingPoint ||
      this.computeBarycenterHub([
        c.listingA?.city?.name || 'Meknès',
        c.listingB?.city?.name || 'Meknès',
        c.listingC?.city?.name || 'Meknès',
      ]);

    const myAccepted =
      viewerId === c.userA?.id
        ? c.acceptedByA
        : viewerId === c.userB?.id
          ? c.acceptedByB
          : viewerId === c.userC?.id
            ? c.acceptedByC
            : false;

    const qrScans =
      c.suggestedMeetingPoint && typeof c.suggestedMeetingPoint === 'object'
        ? (c.suggestedMeetingPoint as any).qrScans || {}
        : {};
    const qrScansCount = ['A', 'B', 'C'].filter((k) => Boolean(qrScans[k])).length;

    return {
      id: c.id,
      cycleKey: c.cycleKey,
      status: c.status,
      matchScore: c.matchScore,
      acceptedByA: c.acceptedByA,
      acceptedByB: c.acceptedByB,
      acceptedByC: c.acceptedByC,
      acceptedCount:
        (c.acceptedByA ? 1 : 0) +
        (c.acceptedByB ? 1 : 0) +
        (c.acceptedByC ? 1 : 0),
      myAccepted,
      qrScans,
      qrScansCount,
      suggestedMeetingPoint: hub,
      stepA: c.listingA ? this.formatListingNode(c.listingA) : null,
      stepB: c.listingB ? this.formatListingNode(c.listingB) : null,
      stepC: c.listingC ? this.formatListingNode(c.listingC) : null,
      messages: Array.isArray(c.messages) ? c.messages : [],
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  async getMyCycles(userId: string) {
    const list = await this.cycleRepo.find({
      where: [
        { userA: { id: userId } },
        { userB: { id: userId } },
        { userC: { id: userId } },
      ],
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
      order: { updatedAt: 'DESC' },
    });
    return list.map((c) => this.serializeCycle(c, userId));
  }

  async getCycleById(cycleId: string, userId: string) {
    const c = await this.cycleRepo.findOne({
      where: { id: cycleId },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });
    if (!c) throw new NotFoundException('Échange circulaire introuvable.');
    if (
      c.userA?.id !== userId &&
      c.userB?.id !== userId &&
      c.userC?.id !== userId
    ) {
      throw new ForbiddenException(
        'Vous ne participez pas à cet échange circulaire.',
      );
    }
    return this.serializeCycle(c, userId);
  }

  /**
   * Propose (initiate) a 3-way barter cycle A -> B -> C -> A.
   */
  async proposeCycle(
    userId: string,
    body: {
      listingAId: string;
      listingBId: string;
      listingCId: string;
      matchScore?: number;
      message?: string;
    },
  ) {
    const [lA, lB, lC] = await Promise.all([
      this.listingRepo.findOne({
        where: { id: body.listingAId },
        relations: { user: true, city: true },
      }),
      this.listingRepo.findOne({
        where: { id: body.listingBId },
        relations: { user: true, city: true },
      }),
      this.listingRepo.findOne({
        where: { id: body.listingCId },
        relations: { user: true, city: true },
      }),
    ]);

    if (!lA || !lB || !lC) {
      throw new NotFoundException('Une des 3 annonces du cycle est introuvable.');
    }

    const uA = lA.user?.id;
    const uB = lB.user?.id;
    const uC = lC.user?.id;
    if (!uA || !uB || !uC || uA === uB || uB === uC || uA === uC) {
      throw new BadRequestException(
        'Un cycle triangulaire nécessite 3 participants distincts.',
      );
    }

    if (userId !== uA && userId !== uB && userId !== uC) {
      throw new ForbiddenException(
        'Vous devez posséder l\'une des 3 annonces pour lancer ce cycle d\'échange.',
      );
    }

    const cycleKey = this.buildCanonicalCycleKey(lA.id, lB.id, lC.id);
    const existing = await this.cycleRepo.findOne({
      where: { cycleKey },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });

    if (existing && existing.status !== 'rejected') {
      return this.acceptCycle(existing.id, userId);
    }

    const hub = this.computeBarycenterHub([
      lA.city?.name || 'Meknès',
      lB.city?.name || 'Meknès',
      lC.city?.name || 'Meknès',
    ]);

    const actorName =
      userId === uA
        ? lA.user.displayName
        : userId === uB
          ? lB.user.displayName
          : lC.user.displayName;

    const initialMessages = body.message?.trim()
      ? [
          {
            id: crypto.randomUUID(),
            senderId: userId,
            senderName: actorName || 'Membre',
            content: body.message.trim(),
            createdAt: new Date().toISOString(),
          },
        ]
      : [];

    const entity = existing || this.cycleRepo.create({ cycleKey });
    entity.userA = lA.user;
    entity.listingA = lA;
    entity.userB = lB.user;
    entity.listingB = lB;
    entity.userC = lC.user;
    entity.listingC = lC;
    entity.acceptedByA = userId === uA;
    entity.acceptedByB = userId === uB;
    entity.acceptedByC = userId === uC;
    entity.status = 'proposed';
    entity.matchScore = body.matchScore || 88;
    entity.suggestedMeetingPoint = hub;
    entity.messages = initialMessages;

    const saved = await this.cycleRepo.save(entity);
    const serialized = await this.getCycleById(saved.id, userId);

    for (const targetId of [uA, uB, uC].filter((id) => id !== userId)) {
      this.notificationsService
        ?.notifyUser(
          targetId,
          NotificationType.OFFER_RECEIVED,
          'Échange circulaire à 3 proposé ! 🔄',
          `${actorName} vous invite dans un échange triangulaire (${lA.title} ↔ ${lB.title} ↔ ${lC.title}).`,
          { cycleId: saved.id, route: `/cycle/${saved.id}` },
        )
        .catch(() => {});
    }

    this.chatGateway?.emitCycleUpdated({
      action: 'proposed',
      cycleId: saved.id,
      actorId: userId,
      actorName,
      cycle: serialized,
      participantIds: [uA, uB, uC],
    });

    return serialized;
  }

  async acceptCycle(cycleId: string, userId: string) {
    const c = await this.cycleRepo.findOne({
      where: { id: cycleId },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });
    if (!c) throw new NotFoundException('Cycle introuvable.');
    if (c.status === 'rejected') {
      throw new BadRequestException('Ce cycle a déjà été refusé.');
    }
    if (c.status === 'completed') {
      throw new BadRequestException('Ce cycle est déjà terminé.');
    }

    let actorName = 'Membre';
    if (c.userA?.id === userId) {
      c.acceptedByA = true;
      actorName = c.userA.displayName;
    } else if (c.userB?.id === userId) {
      c.acceptedByB = true;
      actorName = c.userB.displayName;
    } else if (c.userC?.id === userId) {
      c.acceptedByC = true;
      actorName = c.userC.displayName;
    } else {
      throw new ForbiddenException('Vous ne faites pas partie de ce cycle.');
    }

    if (c.acceptedByA && c.acceptedByB && c.acceptedByC) {
      c.status = 'accepted';
    }

    await this.cycleRepo.save(c);
    const serialized = this.serializeCycle(c, userId);

    this.chatGateway?.emitCycleUpdated({
      action: 'accepted',
      cycleId: c.id,
      actorId: userId,
      actorName,
      cycle: serialized,
      participantIds: [c.userA?.id, c.userB?.id, c.userC?.id],
    });

    return serialized;
  }

  async rejectCycle(cycleId: string, userId: string) {
    const c = await this.cycleRepo.findOne({
      where: { id: cycleId },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });
    if (!c) throw new NotFoundException('Cycle introuvable.');
    if (c.status === 'completed') {
      throw new BadRequestException(
        'Impossible de refuser un cycle déjà terminé.',
      );
    }
    if (
      c.userA?.id !== userId &&
      c.userB?.id !== userId &&
      c.userC?.id !== userId
    ) {
      throw new ForbiddenException('Vous ne faites pas partie de ce cycle.');
    }

    c.status = 'rejected';
    await this.cycleRepo.save(c);
    const serialized = this.serializeCycle(c, userId);

    this.chatGateway?.emitCycleUpdated({
      action: 'rejected',
      cycleId: c.id,
      actorId: userId,
      cycle: serialized,
      participantIds: [c.userA?.id, c.userB?.id, c.userC?.id],
    });

    return serialized;
  }

  async addCycleMessage(cycleId: string, userId: string, contentRaw: string) {
    const content = (contentRaw || '').trim();
    if (!content) throw new BadRequestException('Message vide.');

    const c = await this.cycleRepo.findOne({
      where: { id: cycleId },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });
    if (!c) throw new NotFoundException('Cycle introuvable.');

    let senderName = '';
    if (c.userA?.id === userId) senderName = c.userA.displayName;
    else if (c.userB?.id === userId) senderName = c.userB.displayName;
    else if (c.userC?.id === userId) senderName = c.userC.displayName;
    else throw new ForbiddenException('Accès refusé à cette discussion à 3.');

    const msg = {
      id: crypto.randomUUID(),
      senderId: userId,
      senderName: senderName || 'Membre',
      content: content.slice(0, 1500),
      createdAt: new Date().toISOString(),
    };

    const msgs = Array.isArray(c.messages) ? [...c.messages, msg] : [msg];
    c.messages = msgs.slice(-100);
    await this.cycleRepo.save(c);

    const serialized = this.serializeCycle(c, userId);
    this.chatGateway?.emitCycleUpdated({
      action: 'message',
      cycleId: c.id,
      actorId: userId,
      actorName: senderName,
      cycle: serialized,
      participantIds: [c.userA?.id, c.userB?.id, c.userC?.id],
    });

    return serialized;
  }

  async completeCycle(cycleId: string, userId: string) {
    const c = await this.cycleRepo.findOne({
      where: { id: cycleId },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });
    if (!c) throw new NotFoundException('Cycle introuvable.');
    if (
      c.userA?.id !== userId &&
      c.userB?.id !== userId &&
      c.userC?.id !== userId
    ) {
      throw new ForbiddenException('Accès refusé.');
    }
    if (c.status !== 'accepted') {
      throw new BadRequestException(
        "Les 3 participants doivent d'abord accepter le cycle avant de le clôturer.",
      );
    }

    // Prevent unilateral completion: all 3 QR legs must be scanned by 3 distinct participants
    const qrScans = (c.suggestedMeetingPoint as any)?.qrScans || {};
    const scanners = new Set(
      ['A', 'B', 'C']
        .map((k) => qrScans[k]?.scannedBy)
        .filter((s): s is string => Boolean(s)),
    );
    if (!qrScans.A || !qrScans.B || !qrScans.C || scanners.size < 3) {
      throw new BadRequestException(
        'Validation impossible sans les 3 scans QR mutuels des 3 participants.',
      );
    }

    c.status = 'completed';
    await this.cycleRepo.save(c);

    for (const lid of [c.listingA?.id, c.listingB?.id, c.listingC?.id]) {
      if (lid) {
        await this.listingRepo.update(lid, { status: ListingStatus.EXCHANGED });
      }
    }

    const serialized = this.serializeCycle(c, userId);
    this.chatGateway?.emitCycleUpdated({
      action: 'completed',
      cycleId: c.id,
      actorId: userId,
      cycle: serialized,
      participantIds: [c.userA?.id, c.userB?.id, c.userC?.id],
    });

    return serialized;
  }

  private signCycleQrPayload(cycleId: string, slot: 'A' | 'B' | 'C', ownerId: string): string {
    const secret = getQrSecret();
    const raw = `${cycleId}:${slot}:${ownerId}`;
    const sig = crypto
      .createHmac('sha256', secret)
      .update(raw)
      .digest('hex')
      .slice(0, 32);
    return `TROCLY3:${raw}:${sig}`;
  }

  async getOptimalMeetingPoint(cycleId: string, userId: string) {
    const c = await this.cycleRepo.findOne({
      where: { id: cycleId },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });
    if (!c) throw new NotFoundException('Cycle introuvable.');
    if (
      c.userA?.id !== userId &&
      c.userB?.id !== userId &&
      c.userC?.id !== userId
    ) {
      throw new ForbiddenException('Accès refusé.');
    }

    const cityA = c.listingA?.city?.name || 'Meknès';
    const cityB = c.listingB?.city?.name || 'Meknès';
    const cityC = c.listingC?.city?.name || 'Meknès';
    const hub = this.computeBarycenterHub([cityA, cityB, cityC]);

    const ptA = CITY_COORDS[cityA.toLowerCase()] || { lat: hub.lat, lng: hub.lng };
    const ptB = CITY_COORDS[cityB.toLowerCase()] || { lat: hub.lat, lng: hub.lng };
    const ptC = CITY_COORDS[cityC.toLowerCase()] || { lat: hub.lat, lng: hub.lng };

    const distA = Math.round(haversineKm(ptA.lat, ptA.lng, hub.lat, hub.lng) * 10) / 10;
    const distB = Math.round(haversineKm(ptB.lat, ptB.lng, hub.lat, hub.lng) * 10) / 10;
    const distC = Math.round(haversineKm(ptC.lat, ptC.lng, hub.lat, hub.lng) * 10) / 10;

    return {
      cycleId: c.id,
      hub,
      participants: [
        { slot: 'A', name: c.userA?.displayName || 'A', city: cityA, distanceKm: distA },
        { slot: 'B', name: c.userB?.displayName || 'B', city: cityB, distanceKm: distB },
        { slot: 'C', name: c.userC?.displayName || 'C', city: cityC, distanceKm: distC },
      ],
      averageDistanceKm: Math.round(((distA + distB + distC) / 3) * 10) / 10,
    };
  }

  async getMyCycleQr(cycleId: string, userId: string) {
    const c = await this.cycleRepo.findOne({
      where: { id: cycleId },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });
    if (!c) throw new NotFoundException('Cycle introuvable.');

    let slot: 'A' | 'B' | 'C' | null = null;
    if (c.userA?.id === userId) slot = 'A';
    else if (c.userB?.id === userId) slot = 'B';
    else if (c.userC?.id === userId) slot = 'C';
    if (!slot) throw new ForbiddenException('Vous ne participez pas à ce cycle.');

    if (c.status !== 'accepted' && c.status !== 'completed') {
      throw new BadRequestException(
        'Les 3 membres doivent accepter le cycle avant de générer les QR codes.',
      );
    }

    const qrScans = (c.suggestedMeetingPoint as any)?.qrScans || {};
    const scansCount = ['A', 'B', 'C'].filter((k) => Boolean(qrScans[k])).length;

    return {
      cycleId: c.id,
      slot,
      status: c.status,
      qrPayload: this.signCycleQrPayload(c.id, slot, userId),
      qrScans,
      scansCount,
      suggestedMeetingPoint:
        c.suggestedMeetingPoint ||
        this.computeBarycenterHub([
          c.listingA?.city?.name || 'Meknès',
          c.listingB?.city?.name || 'Meknès',
          c.listingC?.city?.name || 'Meknès',
        ]),
    };
  }

  async scanCycleQr(cycleId: string, scannerId: string, payloadRaw: string) {
    const payload = (payloadRaw || '').trim();
    const parts = payload.split(':');
    if (parts.length !== 5 || parts[0] !== 'TROCLY3') {
      throw new BadRequestException('Format de QR code cycle à 3 invalide.');
    }
    const [, qrCycleId, slotRaw, ownerId] = parts;
    if (qrCycleId !== cycleId || !['A', 'B', 'C'].includes(slotRaw)) {
      throw new BadRequestException('Ce QR code ne correspond pas à ce cycle.');
    }
    const slot = slotRaw as 'A' | 'B' | 'C';
    const expected = this.signCycleQrPayload(cycleId, slot, ownerId);
    if (!safeEqual(expected, payload)) {
      throw new BadRequestException('Signature QR invalide ou falsifiée.');
    }
    if (ownerId === scannerId) {
      throw new BadRequestException(
        'Vous ne pouvez pas scanner votre propre QR code.',
      );
    }

    const c = await this.cycleRepo.findOne({
      where: { id: cycleId },
      relations: {
        userA: true,
        userB: true,
        userC: true,
        listingA: { user: true, city: true },
        listingB: { user: true, city: true },
        listingC: { user: true, city: true },
      },
    });
    if (!c) throw new NotFoundException('Cycle introuvable.');
    if (
      c.userA?.id !== scannerId &&
      c.userB?.id !== scannerId &&
      c.userC?.id !== scannerId
    ) {
      throw new ForbiddenException('Vous ne participez pas à ce cycle.');
    }
    if (c.status !== 'accepted' && c.status !== 'completed') {
      throw new BadRequestException('Ce cycle n\'est pas en état accepté.');
    }

    const baseHub =
      c.suggestedMeetingPoint ||
      this.computeBarycenterHub([
        c.listingA?.city?.name || 'Meknès',
        c.listingB?.city?.name || 'Meknès',
        c.listingC?.city?.name || 'Meknès',
      ]);
    const qrScans = { ...(baseHub as any).qrScans };
    qrScans[slot] = {
      scannedBy: scannerId,
      scannedAt: new Date().toISOString(),
    };
    c.suggestedMeetingPoint = { ...baseHub, qrScans };

    // Require all 3 legs scanned AND all 3 distinct participants to have scanned (prevents 2-party collusion)
    const distinctScanners = new Set(
      ['A', 'B', 'C']
        .map((k) => qrScans[k]?.scannedBy)
        .filter((s): s is string => Boolean(s)),
    );
    const allThreeScanned = Boolean(
      qrScans.A && qrScans.B && qrScans.C && distinctScanners.size >= 3,
    );
    if (allThreeScanned && c.status !== 'completed') {
      c.status = 'completed';
      for (const lid of [c.listingA?.id, c.listingB?.id, c.listingC?.id]) {
        if (lid) {
          await this.listingRepo.update(lid, { status: ListingStatus.EXCHANGED });
        }
      }
    }

    await this.cycleRepo.save(c);
    const serialized = this.serializeCycle(c, scannerId);

    this.chatGateway?.emitCycleUpdated({
      action: allThreeScanned ? 'completed' : 'qr_scanned',
      cycleId: c.id,
      actorId: scannerId,
      cycle: serialized,
      participantIds: [c.userA?.id, c.userB?.id, c.userC?.id],
    });

    return serialized;
  }
}
