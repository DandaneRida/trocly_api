import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stage 4 Migration: Security tables, missing foreign-key & query performance indexes,
 * and unique constraint preventing duplicate reviews per (meeting, reviewer).
 */
export class SecurityPerformanceAndIndexes1795620000002
  implements MigrationInterface
{
  name = 'SecurityPerformanceAndIndexes1795620000002';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Ensure auxiliary security & audit tables exist through migrations
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS user_blocks (
        blocker_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        blocked_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (blocker_id, blocked_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks (blocked_id);

      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        actor varchar(120) NOT NULL,
        action varchar(80) NOT NULL,
        target_type varchar(50),
        target_id varchar(120),
        details text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created ON admin_audit_logs (created_at DESC);
    `);

    // Performance & integrity indexes across core tables
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_listings_user_status ON listings (user_id, status);
      CREATE INDEX IF NOT EXISTS idx_listings_status_created ON listings (status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_offer_items_listing ON offer_items (listing_id);
      CREATE INDEX IF NOT EXISTS idx_offer_items_offer ON offer_items (offer_id);
      CREATE INDEX IF NOT EXISTS idx_meetings_initiator ON meetings (initiator_id);
      CREATE INDEX IF NOT EXISTS idx_meetings_responder ON meetings (responder_id);
      CREATE INDEX IF NOT EXISTS idx_meetings_status_expires ON meetings (status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_reviews_reviewee_revealed ON reviews (reviewee_id, is_revealed);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_unique_meeting_reviewer ON reviews (meeting_id, reviewer_id);
      CREATE INDEX IF NOT EXISTS idx_reports_status_created ON reports (status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_reports_reported_user ON reports (reported_user_id);
      CREATE INDEX IF NOT EXISTS idx_reports_reported_listing ON reports (reported_listing_id);
      CREATE INDEX IF NOT EXISTS idx_messages_offer_created ON messages (offer_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages (offer_id, sender_id) WHERE read_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens (user_id);
      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_active ON refresh_tokens (user_id) WHERE revoked_at IS NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS idx_refresh_tokens_user_active;
      DROP INDEX IF EXISTS idx_device_tokens_user;
      DROP INDEX IF EXISTS idx_messages_unread;
      DROP INDEX IF EXISTS idx_messages_offer_created;
      DROP INDEX IF EXISTS idx_reports_reported_listing;
      DROP INDEX IF EXISTS idx_reports_reported_user;
      DROP INDEX IF EXISTS idx_reports_status_created;
      DROP INDEX IF EXISTS idx_reviews_unique_meeting_reviewer;
      DROP INDEX IF EXISTS idx_reviews_reviewee_revealed;
      DROP INDEX IF EXISTS idx_meetings_status_expires;
      DROP INDEX IF EXISTS idx_meetings_responder;
      DROP INDEX IF EXISTS idx_meetings_initiator;
      DROP INDEX IF EXISTS idx_offer_items_offer;
      DROP INDEX IF EXISTS idx_offer_items_listing;
      DROP INDEX IF EXISTS idx_listings_status_created;
      DROP INDEX IF EXISTS idx_listings_user_status;
      DROP INDEX IF EXISTS idx_admin_audit_logs_created;
    `);
  }
}
