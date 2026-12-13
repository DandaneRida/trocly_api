import { Injectable, Logger, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Offer } from '../offers/offer.entity';
import { User } from '../users/user.entity';

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface SafeMeetingCandidate {
  id: string;
  name: string;
  nameAr: string;
  city: string;
  category: 'train_station' | 'public_square' | 'mall' | 'campus' | 'tram_hub' | 'public_cafe';
  safetyLevel: 'verified_high' | 'public_busy';
  lat: number;
  lng: number;
  distanceUserAKm: number;
  distanceUserBKm: number;
  totalTravelKm: number;
  equidistancePercent: number;
  score: number;
}

const CITY_COORDINATES: Record<string, Coordinates> = {
  meknès: { lat: 33.8935, lng: -5.5473 },
  meknes: { lat: 33.8935, lng: -5.5473 },
  fès: { lat: 34.0331, lng: -5.0003 },
  fes: { lat: 34.0331, lng: -5.0003 },
  rabat: { lat: 34.0209, lng: -6.8416 },
  casablanca: { lat: 33.5731, lng: -7.5898 },
  marrakech: { lat: 31.6295, lng: -7.9811 },
  tanger: { lat: 35.7595, lng: -5.834 },
  agadir: { lat: 30.4278, lng: -9.5981 },
  oujda: { lat: 34.6814, lng: -1.9086 },
  kénitra: { lat: 34.261, lng: -6.5802 },
  kenitra: { lat: 34.261, lng: -6.5802 },
  tétouan: { lat: 35.5785, lng: -5.3684 },
  tetouan: { lat: 35.5785, lng: -5.3684 },
};

const VERIFIED_MOROCCAN_SAFE_ZONES: Array<{
  id: string;
  name: string;
  nameAr: string;
  city: string;
  category: SafeMeetingCandidate['category'];
  lat: number;
  lng: number;
}> = [
  // Meknès
  {
    id: 'mk-elhedim',
    name: 'Place El Hedim (Poste de Police Touristique), Meknès',
    nameAr: 'ساحة الهديم (أمام مفوضية الشرطة السياحية)، مكناس',
    city: 'Meknès',
    category: 'public_square',
    lat: 33.8935,
    lng: -5.5656,
  },
  {
    id: 'mk-gare-amir',
    name: 'Gare ONCF Al Amir Abdelkader, Meknès',
    nameAr: 'محطة القطار الأمير عبد القادر، مكناس',
    city: 'Meknès',
    category: 'train_station',
    lat: 33.8979,
    lng: -5.5319,
  },
  {
    id: 'mk-ensam-marjane',
    name: 'Centre Marjane & Campus ENSAM, Meknès',
    nameAr: 'مرجان وقرب المدرسة الوطنية العليا للفنون والمهن، مكناس',
    city: 'Meknès',
    category: 'mall',
    lat: 33.8581,
    lng: -5.5702,
  },
  {
    id: 'mk-hamria',
    name: 'Place Administrative Hamria, Meknès',
    nameAr: 'الساحة الإدارية حمرية، مكناس',
    city: 'Meknès',
    category: 'public_square',
    lat: 33.8958,
    lng: -5.5412,
  },
  // Corridor Meknès <-> Fès (Ain Taoujdate)
  {
    id: 'at-gare',
    name: 'Gare ONCF Aïn Taoujdate (Mi-chemin Meknès–Fès)',
    nameAr: 'محطة القطار عين تاوجطات (منتصف الطريق مكناس-فاس)',
    city: 'Aïn Taoujdate',
    category: 'train_station',
    lat: 33.9348,
    lng: -5.2194,
  },
  // Fès
  {
    id: 'fs-gare',
    name: 'Gare ONCF Fès-Ville',
    nameAr: 'محطة القطار فاس المدينة',
    city: 'Fès',
    category: 'train_station',
    lat: 34.0474,
    lng: -5.0053,
  },
  {
    id: 'fs-borj',
    name: 'Borj Fez Mall, Fès',
    nameAr: 'المركز التجاري برج فاس',
    city: 'Fès',
    category: 'mall',
    lat: 34.0422,
    lng: -4.9998,
  },
  {
    id: 'fs-boujloud',
    name: 'Place Bab Boujloud, Fès',
    nameAr: 'ساحة باب بوجلود، فاس',
    city: 'Fès',
    category: 'public_square',
    lat: 34.0617,
    lng: -4.9846,
  },
  // Corridor Meknès <-> Rabat (Khémisset / Sidi Kacem)
  {
    id: 'kh-centre',
    name: 'Place Centrale & Commissariat, Khémisset (Mi-chemin Meknès–Rabat)',
    nameAr: 'الساحة المركزية، الخميسات (منتصف الطريق مكناس-الرباط)',
    city: 'Khémisset',
    category: 'public_square',
    lat: 33.824,
    lng: -6.0663,
  },
  {
    id: 'sk-gare',
    name: 'Gare ONCF Sidi Kacem',
    nameAr: 'محطة القطار سيدي قاسم',
    city: 'Sidi Kacem',
    category: 'train_station',
    lat: 34.2265,
    lng: -5.7088,
  },
  // Kénitra
  {
    id: 'kn-gare-tgv',
    name: 'Gare TGV Al Boraq, Kénitra',
    nameAr: 'محطة البراق القنيطرة',
    city: 'Kénitra',
    category: 'train_station',
    lat: 34.2547,
    lng: -6.5784,
  },
  // Rabat & Salé
  {
    id: 'rb-agdal',
    name: 'Gare TGV Rabat-Agdal & Arribat Center',
    nameAr: 'محطة القطار الرباط أكدال وأرباط سنتر',
    city: 'Rabat',
    category: 'train_station',
    lat: 34.0018,
    lng: -6.8562,
  },
  {
    id: 'rb-ville',
    name: 'Gare Rabat-Ville (Avenue Mohammed V)',
    nameAr: 'محطة الرباط المدينة (شارع محمد الخامس)',
    city: 'Rabat',
    category: 'train_station',
    lat: 34.0167,
    lng: -6.8361,
  },
  // Corridor Rabat <-> Casablanca (Mohammedia / Bouznika)
  {
    id: 'mh-gare',
    name: 'Gare ONCF Mohammédia (Mi-chemin Rabat–Casablanca)',
    nameAr: 'محطة القطار المحمدية (منتصف الطريق الرباط-الدار البيضاء)',
    city: 'Mohammédia',
    category: 'train_station',
    lat: 33.6873,
    lng: -7.383,
  },
  {
    id: 'bz-gare',
    name: 'Gare ONCF Bouznika',
    nameAr: 'محطة القطار بوزنيقة',
    city: 'Bouznika',
    category: 'train_station',
    lat: 33.7894,
    lng: -7.1597,
  },
  // Casablanca
  {
    id: 'cs-voyageurs',
    name: 'Gare TGV Casa-Voyageurs',
    nameAr: 'محطة البراق الدار البيضاء المسافرين',
    city: 'Casablanca',
    category: 'train_station',
    lat: 33.5898,
    lng: -7.5908,
  },
  {
    id: 'cs-moroccomall',
    name: 'Morocco Mall, Casablanca',
    nameAr: 'موروكو مول، الدار البيضاء',
    city: 'Casablanca',
    category: 'mall',
    lat: 33.5761,
    lng: -7.707,
  },
  {
    id: 'cs-nationsunies',
    name: 'Place des Nations Unies (Station Tramway), Casablanca',
    nameAr: 'ساحة الأمم المتحدة (محطة الترامواي)، الدار البيضاء',
    city: 'Casablanca',
    category: 'tram_hub',
    lat: 33.5952,
    lng: -7.6187,
  },
  // Corridor Casa <-> Marrakech (Settat / Ben Guerir)
  {
    id: 'st-gare',
    name: 'Gare ONCF Settat (Axe Casa–Marrakech)',
    nameAr: 'محطة القطار سطات',
    city: 'Settat',
    category: 'train_station',
    lat: 33.001,
    lng: -7.6166,
  },
  {
    id: 'bg-um6p',
    name: 'Gare ONCF Ben Guerir & Ville Verte UM6P',
    nameAr: 'محطة القطار ابن جرير والمدينة الخضراء',
    city: 'Ben Guerir',
    category: 'campus',
    lat: 32.235,
    lng: -7.953,
  },
  // Marrakech
  {
    id: 'mr-gare',
    name: 'Gare ONCF Marrakech & Menara Mall',
    nameAr: 'محطة القطار مراكش ومنارة مول',
    city: 'Marrakech',
    category: 'train_station',
    lat: 31.6305,
    lng: -8.017,
  },
  // Tanger & Tétouan
  {
    id: 'tg-ville',
    name: 'Gare TGV Tanger-Ville & Tanger City Mall',
    nameAr: 'محطة البراق طنجة المدينة وطنجة سيتي مول',
    city: 'Tanger',
    category: 'train_station',
    lat: 35.7727,
    lng: -5.786,
  },
  {
    id: 'tt-feddan',
    name: 'Place El Feddan, Tétouan',
    nameAr: 'ساحة الفدان، تطوان',
    city: 'Tétouan',
    category: 'public_square',
    lat: 35.5711,
    lng: -5.3724,
  },
  // Agadir & Oujda
  {
    id: 'ag-souk',
    name: 'Marina & Corniche d’Agadir (Poste Police)',
    nameAr: 'مارينا وكورنيش أكادير',
    city: 'Agadir',
    category: 'public_square',
    lat: 30.4215,
    lng: -9.6075,
  },
  {
    id: 'oj-gare',
    name: 'Gare ONCF Oujda-Ville',
    nameAr: 'محطة القطار وجدة',
    city: 'Oujda',
    category: 'train_station',
    lat: 34.6805,
    lng: -1.919,
  },
];

@Injectable()
export class OptimalMeetingService {
  private readonly logger = new Logger(OptimalMeetingService.name);

  constructor(
    @InjectRepository(Offer) private offerRepo: Repository<Offer>,
    @InjectRepository(User) private userRepo: Repository<User>,
  ) {}

  resolveCityCoordinates(cityName?: string | null): Coordinates {
    const key = (cityName || 'Meknès').trim().toLowerCase();
    return CITY_COORDINATES[key] || CITY_COORDINATES['meknès'];
  }

  /**
   * Exact Haversine great-circle distance in kilometers
   */
  haversineKm(a: Coordinates, b: Coordinates): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const sinLat = Math.sin(dLat / 2);
    const sinLng = Math.sin(dLng / 2);
    const h =
      sinLat * sinLat +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /**
   * Exact 3D Cartesian spherical midpoint between two geographic coordinates
   */
  computeSphericalMidpoint(a: Coordinates, b: Coordinates): Coordinates {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const toDeg = (rad: number) => (rad * 180) / Math.PI;

    const lat1 = toRad(a.lat);
    const lng1 = toRad(a.lng);
    const lat2 = toRad(b.lat);
    const lng2 = toRad(b.lng);

    const x =
      (Math.cos(lat1) * Math.cos(lng1) + Math.cos(lat2) * Math.cos(lng2)) / 2;
    const y =
      (Math.cos(lat1) * Math.sin(lng1) + Math.cos(lat2) * Math.sin(lng2)) / 2;
    const z = (Math.sin(lat1) + Math.sin(lat2)) / 2;

    const centralLng = Math.atan2(y, x);
    const hyp = Math.sqrt(x * x + y * y);
    const centralLat = Math.atan2(z, hyp);

    return {
      lat: Math.round(toDeg(centralLat) * 100000) / 100000,
      lng: Math.round(toDeg(centralLng) * 100000) / 100000,
    };
  }

  /**
   * Queries OpenStreetMap Nominatim/Overpass around the geodesic midpoint
   * for additional busy public places when users provide custom GPS coordinates.
   */
  private async discoverOsmPublicVenuesNearMidpoint(
    midpoint: Coordinates,
  ): Promise<
    Array<{
      id: string;
      name: string;
      nameAr: string;
      city: string;
      category: SafeMeetingCandidate['category'];
      safetyLevel: SafeMeetingCandidate['safetyLevel'];
      lat: number;
      lng: number;
    }>
  > {
    const isJest =
      process.env.JEST_WORKER_ID !== undefined &&
      /^\d+$/.test(process.env.JEST_WORKER_ID);
    if (isJest) return [];

    try {
      const query = `[out:json][timeout:3];(node["railway"="station"](around:8000,${midpoint.lat},${midpoint.lng});node["shop"="mall"](around:6000,${midpoint.lat},${midpoint.lng});node["amenity"="police"](around:5000,${midpoint.lat},${midpoint.lng}););out body 5;`;
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return [];
      const data: any = await res.json();
      if (!Array.isArray(data?.elements)) return [];
      return data.elements
        .filter((el: any) => el.lat && el.lon && (el.tags?.name || el.tags?.['name:fr']))
        .map((el: any) => {
          const name = el.tags['name:fr'] || el.tags.name;
          const nameAr = el.tags['name:ar'] || name;
          const cat: SafeMeetingCandidate['category'] =
            el.tags.railway === 'station'
              ? 'train_station'
              : el.tags.shop === 'mall'
                ? 'mall'
                : 'public_square';
          return {
            id: `osm-${el.id}`,
            name: `${name} (Safe Point OSM)`,
            nameAr,
            city: el.tags['addr:city'] || 'Point Médian',
            category: cat,
            safetyLevel: 'public_busy' as const,
            lat: Number(el.lat),
            lng: Number(el.lon),
          };
        });
    } catch {
      return [];
    }
  }

  /**
   * Computes optimal, equidistant, and safe public meeting points between User A and User B.
   */
  async suggestOptimalPoints(params: {
    requesterId: string;
    offerId?: string;
    partnerId?: string;
    latA?: number;
    lngA?: number;
    latB?: number;
    lngB?: number;
  }) {
    let userA = await this.userRepo.findOne({
      where: { id: params.requesterId },
      relations: { city: true },
    });
    let userB: User | null = null;

    if (params.offerId) {
      const offer = await this.offerRepo.findOne({
        where: { id: params.offerId },
        relations: {
          initiator: { city: true },
          responder: { city: true },
          items: { listing: { city: true, user: true } },
        },
      });
      if (!offer) {
        throw new NotFoundException('Offre introuvable');
      }
      const isParticipant =
        offer.initiator?.id === params.requesterId ||
        offer.responder?.id === params.requesterId;
      if (!isParticipant) {
        throw new ForbiddenException('Vous ne participez pas à cette offre');
      }
      userA =
        offer.initiator?.id === params.requesterId
          ? offer.initiator
          : offer.responder;
      userB =
        offer.initiator?.id === params.requesterId
          ? offer.responder
          : offer.initiator;
    } else if (params.partnerId) {
      // Prevent IDOR: only disclose a partner's city/location if an offer exists between the two users
      const sharedOffer = await this.offerRepo.findOne({
        where: [
          {
            initiator: { id: params.requesterId },
            responder: { id: params.partnerId },
          },
          {
            initiator: { id: params.partnerId },
            responder: { id: params.requesterId },
          },
        ],
        relations: { initiator: { city: true }, responder: { city: true } },
      });
      if (!sharedOffer) {
        throw new ForbiddenException(
          'Aucune offre active trouvée avec cet utilisateur.',
        );
      }
      userB =
        sharedOffer.initiator?.id === params.partnerId
          ? sharedOffer.initiator
          : sharedOffer.responder;
    }

    const isValidLat = (v?: number) =>
      v !== undefined && !Number.isNaN(v) && Number.isFinite(v) && v >= -90 && v <= 90;
    const isValidLng = (v?: number) =>
      v !== undefined && !Number.isNaN(v) && Number.isFinite(v) && v >= -180 && v <= 180;

    const cityA = userA?.city?.name || 'Meknès';
    const cityB = userB?.city?.name || cityA;

    const baseCoordsA = this.resolveCityCoordinates(cityA);
    const baseCoordsB = this.resolveCityCoordinates(cityB);

    // Slight deterministic offset when both users are in the same city without GPS so midpoint picks central plaza
    const sameCityNoGps =
      cityA.toLowerCase() === cityB.toLowerCase() &&
      !isValidLat(params.latA) &&
      !isValidLat(params.latB);

    const coordsA: Coordinates = {
      lat: isValidLat(params.latA)
        ? params.latA!
        : baseCoordsA.lat + (sameCityNoGps ? 0.012 : 0),
      lng: isValidLng(params.lngA)
        ? params.lngA!
        : baseCoordsA.lng - (sameCityNoGps ? 0.015 : 0),
    };

    const coordsB: Coordinates = {
      lat: isValidLat(params.latB)
        ? params.latB!
        : baseCoordsB.lat - (sameCityNoGps ? 0.012 : 0),
      lng: isValidLng(params.lngB)
        ? params.lngB!
        : baseCoordsB.lng + (sameCityNoGps ? 0.015 : 0),
    };

    const midpoint = this.computeSphericalMidpoint(coordsA, coordsB);
    const directDistanceKm =
      Math.round(this.haversineKm(coordsA, coordsB) * 10) / 10;

    const osmSpots = await this.discoverOsmPublicVenuesNearMidpoint(midpoint);
    const allSpots = [
      ...VERIFIED_MOROCCAN_SAFE_ZONES.map((z) => ({
        ...z,
        safetyLevel: 'verified_high' as const,
      })),
      ...osmSpots,
    ];

    const ranked: SafeMeetingCandidate[] = allSpots.map((spot) => {
      const spotCoords = { lat: spot.lat, lng: spot.lng };
      const dA = this.haversineKm(coordsA, spotCoords);
      const dB = this.haversineKm(coordsB, spotCoords);
      const total = dA + dB;
      const imbalance = Math.abs(dA - dB);

      // Equidistance ratio (100% = exact equal travel distance for both users)
      const equidistancePercent =
        total > 0.2
          ? Math.max(0, Math.round((1 - imbalance / total) * 100))
          : 100;

      // Safety bonus for verified stations / police-monitored plazas
      const safetyBonusKm = spot.safetyLevel === 'verified_high' ? 1.5 : 0;

      // Lower cost = closer to shortest path AND fair/equidistant to both A and B
      const cost = total + 1.6 * imbalance - safetyBonusKm;
      const normalizedScore = Math.max(
        10,
        Math.min(99, Math.round(100 - (cost / Math.max(directDistanceKm, 4)) * 18)),
      );

      return {
        id: spot.id,
        name: spot.name,
        nameAr: spot.nameAr,
        city: spot.city,
        category: spot.category,
        safetyLevel: spot.safetyLevel,
        lat: spot.lat,
        lng: spot.lng,
        distanceUserAKm: Math.round(dA * 10) / 10,
        distanceUserBKm: Math.round(dB * 10) / 10,
        totalTravelKm: Math.round(total * 10) / 10,
        equidistancePercent,
        score: normalizedScore,
      };
    });

    ranked.sort((x, y) => {
      const costX = x.totalTravelKm + 1.6 * Math.abs(x.distanceUserAKm - x.distanceUserBKm);
      const costY = y.totalTravelKm + 1.6 * Math.abs(y.distanceUserAKm - y.distanceUserBKm);
      return costX - costY;
    });

    const recommendations = ranked.slice(0, 5);

    return {
      userA: {
        id: userA?.id || params.requesterId,
        name: userA?.displayName || 'Vous',
        city: cityA,
        lat: coordsA.lat,
        lng: coordsA.lng,
      },
      userB: {
        id: userB?.id || '',
        name: userB?.displayName || 'Partenaire',
        city: cityB,
        lat: coordsB.lat,
        lng: coordsB.lng,
      },
      midpoint,
      directDistanceKm,
      optimalSpot: recommendations[0] || null,
      recommendations,
    };
  }
}
