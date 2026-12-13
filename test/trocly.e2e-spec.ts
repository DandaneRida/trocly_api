import { jest } from '@jest/globals';
import * as dotenv from 'dotenv';
dotenv.config();

jest.setTimeout(30000);

import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { DataSource } from 'typeorm';

describe('Trocly Full Integration Flow (e2e)', () => {
  let app: INestApplication;
  let tokenA = '';
  let tokenB = '';
  let listingAId = '';
  let listingBId = '';
  let offerId = '';
  let meetingId = '';
  let qrA = '';
  let qrB = '';
  let validCityId = 1;

  const phoneA = `+212699${Math.floor(100000 + Math.random() * 899999)}`;
  const phoneB = `+212698${Math.floor(100000 + Math.random() * 899999)}`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  }, 30000);

  afterAll(async () => {
    if (app) {
      try {
        const ds = app.get(DataSource);
        const testUsers = await ds.query(
          `SELECT id FROM users WHERE whatsapp_number IN ($1, $2)`,
          [phoneA, phoneB],
        );
        const uids = testUsers.map((u: any) => u.id);
        if (uids.length > 0) {
          await ds.query(`DELETE FROM reviews WHERE reviewer_id = ANY($1) OR reviewee_id = ANY($1)`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM meetings WHERE initiator_id = ANY($1) OR responder_id = ANY($1)`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM messages WHERE sender_id = ANY($1)`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM offer_items WHERE offer_id IN (SELECT id FROM offers WHERE initiator_id = ANY($1) OR responder_id = ANY($1))`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM offers WHERE initiator_id = ANY($1) OR responder_id = ANY($1)`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM favorites WHERE user_id = ANY($1)`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM listings WHERE user_id = ANY($1)`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM refresh_tokens WHERE user_id = ANY($1)`, [uids]).catch(() => {});
          await ds.query(`DELETE FROM users WHERE id = ANY($1)`, [uids]).catch(() => {});
        }
      } catch {}
      await app.close();
    }
  });

  async function registerUser(phoneNumber: string, displayName: string) {
    await request(app.getHttpServer())
      .post('/auth/send-otp')
      .send({ phoneNumber })
      .expect(201);

    const v = await request(app.getHttpServer())
      .post('/auth/verify-otp')
      .send({ phoneNumber, code: '123456' })
      .expect(201);

    const tempToken = v.body.accessToken || v.body.tempToken;
    if (v.body.isNewUser || v.body.requiresProfile) {
      const c = await request(app.getHttpServer())
        .post('/auth/complete-profile')
        .set('Authorization', `Bearer ${tempToken}`)
        .send({ displayName, cityId: validCityId })
        .expect(201);
      return c.body.accessToken as string;
    }
    return tempToken as string;
  }

  it('1. GET /cities returns seeded Moroccan cities', async () => {
    const res = await request(app.getHttpServer()).get('/cities').expect(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThanOrEqual(5);
    validCityId = res.body[0].id;
  });

  it('rejects malformed UUID route parameters with 400', async () => {
    await request(app.getHttpServer())
      .get('/listings/not-a-uuid')
      .expect(400);
    await request(app.getHttpServer()).get('/cities/1').expect(200);
  });

  it('2. Registers two distinct users via OTP + JWT', async () => {
    tokenA = await registerUser(phoneA, 'User A E2E');
    tokenB = await registerUser(phoneB, 'User B E2E');
    expect(tokenA).toBeTruthy();
    expect(tokenB).toBeTruthy();
  });

  it('3. Creates listings, rejects B2 duplicate (409), and isolates /my-listings per user', async () => {
    const ts = Date.now();
    const resA = await request(app.getHttpServer())
      .post('/listings')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: `Velo E2E ${ts}`,
        description: 'VTT test',
        category: 'Sport',
        condition: 'tres_bon',
        estimatedValue: 0,
        cityId: validCityId,
        photos: [],
      })
      .expect(201);
    listingAId = resA.body.id;

    // B2 duplicate must be rejected with 409
    await request(app.getHttpServer())
      .post('/listings')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: `Velo E2E ${ts}`,
        description: 'VTT test',
        category: 'Sport',
        condition: 'tres_bon',
        estimatedValue: 0,
        cityId: validCityId,
        photos: [],
      })
      .expect(409);

    const resB = await request(app.getHttpServer())
      .post('/listings')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        title: `Console E2E ${ts}`,
        description: 'Console test',
        category: 'Électronique',
        condition: 'bon',
        estimatedValue: 0,
        cityId: validCityId,
        photos: [],
      })
      .expect(201);
    listingBId = resB.body.id;

    // Profile /my-listings for User B must ONLY contain User B's listing, never User A's!
    const myB = await request(app.getHttpServer())
      .get('/listings/user/my-listings')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    const idsB = myB.body.map((l: any) => l.id);
    expect(idsB).toContain(listingBId);
    expect(idsB).not.toContain(listingAId);
  });

  it('4. Rejects self-offer and empty offer, then creates valid offer between User B -> User A', async () => {
    // Self-offer rejected
    await request(app.getHttpServer())
      .post('/offers')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ targetListingId: listingAId, offeringListingIds: [listingAId] })
      .expect(400);

    // Empty offeringListingIds rejected
    await request(app.getHttpServer())
      .post('/offers')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ targetListingId: listingAId, offeringListingIds: [] })
      .expect(400);

    // Valid offer from User B to User A
    const offerRes = await request(app.getHttpServer())
      .post('/offers')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        targetListingId: listingAId,
        offeringListingIds: [listingBId],
        soultePossible: true,
        message: 'Bonjour, intéressé par votre vélo',
      })
      .expect(201);
    offerId = offerRes.body.id;
    expect(offerId).toBeTruthy();

    // User A accepts the offer
    await request(app.getHttpServer())
      .patch(`/offers/${offerId}/accept`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
  });

  it('5. Exchanges real-time chat messages and checks notifications', async () => {
    await request(app.getHttpServer())
      .post(`/messages/offer/${offerId}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ content: 'On se retrouve Place El Hedim ?' })
      .expect(201);

    const msgs = await request(app.getHttpServer())
      .get(`/messages/offer/${offerId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(msgs.body.length).toBeGreaterThanOrEqual(1);

    const notifs = await request(app.getHttpServer())
      .get('/notifications')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(notifs.body.length).toBeGreaterThanOrEqual(1);
  });

  it('6. Proposes meeting, accepts + generates 2 QR codes, validates via double scan, and posts mutual reviews', async () => {
    const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const mRes = await request(app.getHttpServer())
      .post('/meetings')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        offerId,
        proposedLocation: 'Place El Hedim, Meknès',
        scheduledAt,
      })
      .expect(201);
    meetingId = mRes.body.id;

    const accRes = await request(app.getHttpServer())
      .post(`/meetings/${meetingId}/accept`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    qrB = accRes.body.qrPayloadInitiator; // User B initiated meeting
    qrA = accRes.body.qrPayloadResponder; // User A responded
    expect(qrA).toBeTruthy();
    expect(qrB).toBeTruthy();

    // Self-scan rejected
    await request(app.getHttpServer())
      .post('/meetings/qr/scan')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ payload: qrA })
      .expect(400);

    // 1st cross-scan -> still accepted
    const scan1 = await request(app.getHttpServer())
      .post('/meetings/qr/scan')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ payload: qrB })
      .expect(201);
    expect(scan1.body.status).toBe('accepted');

    // 2nd cross-scan -> validated
    const scan2 = await request(app.getHttpServer())
      .post('/meetings/qr/scan')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ payload: qrA })
      .expect(201);
    expect(scan2.body.status).toBe('validated');

    // Mutual blind reviews
    const rev1 = await request(app.getHttpServer())
      .post('/reviews')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ meetingId, rating: 5, comment: 'Top', tags: ['Ponctuel'] })
      .expect(201);
    expect(rev1.body.isRevealed).toBe(false);

    const rev2 = await request(app.getHttpServer())
      .post('/reviews')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ meetingId, rating: 5, comment: 'Parfait', tags: ['Objet conforme'] })
      .expect(201);
    expect(rev2.body.isRevealed).toBe(true);
  });

  it('7. Syncs Favorites, computes Smart Matches, and returns Admin KPIs', async () => {
    // Create a fresh active listing for User A to favorite & match
    const newListing = await request(app.getHttpServer())
      .post('/listings')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: `Sneakers Test ${Date.now()}`,
        description: 'Pointure 42',
        category: 'Vêtements',
        condition: 'neuf',
        estimatedValue: 0,
        cityId: validCityId,
        photos: [],
        attributes: { wishes: ['Veste'] },
      })
      .expect(201);

    const favAdd = await request(app.getHttpServer())
      .post(`/favorites/${newListing.body.id}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(201);
    expect(favAdd.body.favorited).toBe(true);

    const favList = await request(app.getHttpServer())
      .get('/favorites')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    expect(favList.body.some((l: any) => l.id === newListing.body.id)).toBe(true);

    const matches = await request(app.getHttpServer())
      .get('/listings/matches')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    expect(Array.isArray(matches.body)).toBe(true);

    // Non-admin user MUST be blocked by AdminGuard with 403
    await request(app.getHttpServer())
      .get('/admin/dashboard')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);

    // Real admin login succeeds and accesses /admin/dashboard
    const adminLogin = await request(app.getHttpServer())
      .post('/admin/login')
      .send({
        email: process.env.ADMIN_EMAIL || 'admin@trocly.ma',
        password: process.env.ADMIN_PASSWORD || 'TroclyAdmin2026!',
      })
      .expect(201);
    const adminToken = adminLogin.body.accessToken;
    expect(adminToken).toBeTruthy();

    const adminDash = await request(app.getHttpServer())
      .get('/admin/dashboard')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminDash.body.users.total).toBeGreaterThanOrEqual(2);
  });

  it('8. Updates own profile (+WhatsApp), blocks/unblocks user, suggests AI fields, and serves GET /admin/ai-cycles to admins only', async () => {
    const meA = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    const meB = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    const userAId = meA.body.id;
    const userBId = meB.body.id;
    expect(userAId).toBeTruthy();
    expect(userBId).toBeTruthy();

    const linkedWhatsapp = `+212677${Math.floor(100000 + Math.random() * 899999)}`;
    const updated = await request(app.getHttpServer())
      .patch('/users/me')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        displayName: 'User A Updated',
        cityId: validCityId,
        photo: '/uploads/test-avatar.png',
        whatsappNumber: linkedWhatsapp,
      })
      .expect(200);
    expect(updated.body.displayName).toBe('User A Updated');
    expect(updated.body.photo).toBe('/uploads/test-avatar.png');
    expect(updated.body.whatsappNumber).toBe(linkedWhatsapp);
    expect(updated.body.passwordHash).toBeUndefined();

    // Update phoneA reference for cleanup in afterAll
    const pub = await request(app.getHttpServer())
      .get(`/users/${userAId}/public-profile`)
      .expect(200);
    expect(pub.body.displayName).toBe('User A Updated');
    expect(pub.body.eco).toBeDefined();
    expect(typeof pub.body.eco.co2SavedKg).toBe('number');
    expect(pub.body.eco.itemsReused).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(pub.body.badges)).toBe(true);

    // AI Suggest endpoint
    const aiSug = await request(app.getHttpServer())
      .post('/listings/ai-suggest')
      .send({ title: 'iPhone 13 Pro Max' })
      .expect(201);
    expect(aiSug.body.category).toBe('Électronique');
    expect(aiSug.body.suggestedWishesFr.length).toBe(3);

    // Block / unblock User B
    await request(app.getHttpServer())
      .post(`/users/${userBId}/block`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);

    const blockedList = await request(app.getHttpServer())
      .get('/users/me/blocked')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(blockedList.body.some((u: any) => u.id === userBId)).toBe(true);

    await request(app.getHttpServer())
      .delete(`/users/${userBId}/block`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    // Restore original phoneA so afterAll cleanup matches whatsapp_number
    await request(app.getHttpServer())
      .patch('/users/me')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ whatsappNumber: phoneA })
      .expect(200);

    // Non-admin blocked on /admin/ai-cycles; admin allowed
    await request(app.getHttpServer())
      .get('/admin/ai-cycles')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);

    const adminLogin = await request(app.getHttpServer())
      .post('/admin/login')
      .send({
        email: process.env.ADMIN_EMAIL || 'admin@trocly.ma',
        password: process.env.ADMIN_PASSWORD || 'TroclyAdmin2026!',
      })
      .expect(201);

    // Public swap certificate verification (no JWT required)
    const refHex = meetingId.replace(/-/g, '').slice(0, 8).toUpperCase();
    const certVerify = await request(app.getHttpServer())
      .get(`/meetings/verify/TRC-${refHex}`)
      .expect(200);
    expect(certVerify.body.verified).toBe(true);

    // Similar listings endpoint
    const simRes = await request(app.getHttpServer())
      .get(`/listings/${listingAId}/similar`)
      .expect(200);
    expect(Array.isArray(simRes.body)).toBe(true);

    const aiCycles = await request(app.getHttpServer())
      .get('/admin/ai-cycles')
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`)
      .expect(200);
    expect(aiCycles.body.moderation).toBeDefined();
    expect(Array.isArray(aiCycles.body.rejectedListings)).toBe(true);
    expect(Array.isArray(aiCycles.body.activeCycles)).toBe(true);
    expect(Array.isArray(aiCycles.body.detectedCycles)).toBe(true);

    const auditLogs = await request(app.getHttpServer())
      .get('/admin/audit-logs')
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`)
      .expect(200);
    expect(Array.isArray(auditLogs.body)).toBe(true);

    // Malformed UUID returns 400 Bad Request instead of 500 DB error
    await request(app.getHttpServer())
      .get('/listings/not-a-uuid')
      .expect(400);

    // DTO validation rejects invalid listing & out-of-range review rating with 400
    await request(app.getHttpServer())
      .post('/listings')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ title: 'A', category: 'Maison', condition: 'bon', cityId: validCityId })
      .expect(400);

    await request(app.getHttpServer())
      .post('/reviews')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ meetingId, rating: 9 })
      .expect(400);

    // Client crash telemetry endpoint accepts structured report
    const crashRes = await request(app.getHttpServer())
      .post('/health/client-crash')
      .send({ message: 'E2E synthetic crash', platform: 'flutter-test', route: '/feed' })
      .expect(201);
    expect(crashRes.body.recorded).toBe(true);
  });
});
