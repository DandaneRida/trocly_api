import { jest } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { CyclesService } from './cycles.service';

describe('CyclesService — Directed 3-Way Barter Cycle Detection (A -> B -> C -> A)', () => {
  it('computes canonical cycle key invariant to cyclic rotation', () => {
    const svc = new CyclesService({} as any, {} as any, {} as any, {} as any);
    const k1 = svc.buildCanonicalCycleKey('L1', 'L2', 'L3');
    const k2 = svc.buildCanonicalCycleKey('L2', 'L3', 'L1');
    const k3 = svc.buildCanonicalCycleKey('L3', 'L1', 'L2');
    const kReverse = svc.buildCanonicalCycleKey('L1', 'L3', 'L2');

    expect(k1).toBe(k2);
    expect(k2).toBe(k3);
    expect(k1).not.toBe(kReverse);
  });

  it('detects a valid 3-user barter cycle where A wants B, B wants C, and C wants A', async () => {
    const fakeListings: any[] = [
      {
        id: 'list-A',
        title: 'iPhone 13 Pro',
        category: 'Électronique',
        condition: 'Très bon état',
        estimatedValue: 4500,
        photos: [],
        attributes: { wishes: ['Vélo VTT', 'Sport'] },
        user: { id: 'user-A', displayName: 'Amine' },
        city: { id: 1, name: 'Meknès' },
      },
      {
        id: 'list-B',
        title: 'Vélo VTT Rockrider',
        category: 'Sport',
        condition: 'Bon état',
        estimatedValue: 4200,
        photos: [],
        attributes: { wishes: ['PlayStation 5', 'Console'] },
        user: { id: 'user-B', displayName: 'Youssef' },
        city: { id: 1, name: 'Meknès' },
      },
      {
        id: 'list-C',
        title: 'Console PlayStation 5',
        category: 'Électronique',
        condition: 'Neuf',
        estimatedValue: 4800,
        photos: [],
        attributes: { wishes: ['iPhone 13', 'Téléphone'] },
        user: { id: 'user-C', displayName: 'Salma' },
        city: { id: 2, name: 'Fès' },
      },
    ];

    const mockListingRepo = {
      find: jest.fn(async () => fakeListings),
    } as any;
    const mockCycleRepo = {
      find: jest.fn(async () => []),
    } as any;
    const mockWishlistRepo = {
      find: jest.fn(async () => []),
    } as any;

    const svc = new CyclesService(
      mockCycleRepo,
      mockListingRepo,
      {} as any,
      mockWishlistRepo,
    );

    const cycles = await svc.detectCyclesForUser('user-A', 10);
    expect(cycles.length).toBe(1);
    expect(cycles[0].isViewerParticipant).toBe(true);
    expect(cycles[0].stepA.userId).toBe('user-A');
    expect(cycles[0].stepB.userId).toBe('user-B');
    expect(cycles[0].stepC.userId).toBe('user-C');
    expect(cycles[0].matchScore).toBeGreaterThanOrEqual(80);
  });

  it('generates signed 3-way QR tokens, rejects self-scan, and completes cycle after all 3 scans', async () => {
    const cycleEntity: any = {
      id: 'cycle-123',
      cycleKey: 'k1',
      status: 'accepted',
      matchScore: 92,
      acceptedByA: true,
      acceptedByB: true,
      acceptedByC: true,
      userA: { id: 'user-A', displayName: 'Amine' },
      userB: { id: 'user-B', displayName: 'Youssef' },
      userC: { id: 'user-C', displayName: 'Salma' },
      listingA: { id: 'lA', title: 'iPhone', city: { name: 'Meknès' }, user: { id: 'user-A', displayName: 'Amine' } },
      listingB: { id: 'lB', title: 'VTT', city: { name: 'Fès' }, user: { id: 'user-B', displayName: 'Youssef' } },
      listingC: { id: 'lC', title: 'PS5', city: { name: 'Rabat' }, user: { id: 'user-C', displayName: 'Salma' } },
      suggestedMeetingPoint: null,
      messages: [],
    };

    const mockCycleRepo = {
      findOne: jest.fn(async () => cycleEntity),
      save: jest.fn(async (c: any) => c),
    } as any;
    const mockListingRepo = {
      update: jest.fn(async () => ({})),
    } as any;

    const svc = new CyclesService(
      mockCycleRepo,
      mockListingRepo,
      {} as any,
      {} as any,
    );

    const mp = await svc.getOptimalMeetingPoint('cycle-123', 'user-A');
    expect(mp.hub.name).toBeTruthy();
    expect(mp.participants.length).toBe(3);

    const qrA = await svc.getMyCycleQr('cycle-123', 'user-A');
    const qrB = await svc.getMyCycleQr('cycle-123', 'user-B');
    const qrC = await svc.getMyCycleQr('cycle-123', 'user-C');

    // Self-scan rejected
    await expect(
      svc.scanCycleQr('cycle-123', 'user-A', qrA.qrPayload),
    ).rejects.toThrow(BadRequestException);

    // 3 cross-scans complete the cycle
    const s1 = await svc.scanCycleQr('cycle-123', 'user-C', qrA.qrPayload);
    expect(s1.qrScansCount).toBe(1);
    expect(s1.status).toBe('accepted');

    const s2 = await svc.scanCycleQr('cycle-123', 'user-A', qrB.qrPayload);
    expect(s2.qrScansCount).toBe(2);

    const s3 = await svc.scanCycleQr('cycle-123', 'user-B', qrC.qrPayload);
    expect(s3.qrScansCount).toBe(3);
    expect(s3.status).toBe('completed');
    expect(mockListingRepo.update).toHaveBeenCalledTimes(3);
  });
});
