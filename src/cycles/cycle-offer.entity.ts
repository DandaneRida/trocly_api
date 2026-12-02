import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  type Relation,
} from 'typeorm';
import { User } from '../users/user.entity';
import { Listing } from '../listings/listing.entity';

/**
 * 3-Way Triangular Barter Cycle (A -> B -> C -> A):
 * - A owns listingA and wants listingB (so B gives listingB to A)
 * - B owns listingB and wants listingC (so C gives listingC to B)
 * - C owns listingC and wants listingA (so A gives listingA to C)
 */
@Entity('cycle_offers')
export class CycleOffer {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'cycle_key', type: 'varchar', length: 140, unique: true })
  cycleKey: string;

  @ManyToOne(() => User, { eager: true })
  @JoinColumn({ name: 'user_a_id' })
  userA: Relation<User>;

  @ManyToOne(() => Listing, { eager: true })
  @JoinColumn({ name: 'listing_a_id' })
  listingA: Relation<Listing>;

  @ManyToOne(() => User, { eager: true })
  @JoinColumn({ name: 'user_b_id' })
  userB: Relation<User>;

  @ManyToOne(() => Listing, { eager: true })
  @JoinColumn({ name: 'listing_b_id' })
  listingB: Relation<Listing>;

  @ManyToOne(() => User, { eager: true })
  @JoinColumn({ name: 'user_c_id' })
  userC: Relation<User>;

  @ManyToOne(() => Listing, { eager: true })
  @JoinColumn({ name: 'listing_c_id' })
  listingC: Relation<Listing>;

  @Column({ name: 'accepted_by_a', type: 'boolean', default: false })
  acceptedByA: boolean;

  @Column({ name: 'accepted_by_b', type: 'boolean', default: false })
  acceptedByB: boolean;

  @Column({ name: 'accepted_by_c', type: 'boolean', default: false })
  acceptedByC: boolean;

  @Column({ type: 'varchar', length: 32, default: 'proposed' })
  status: string;

  @Column({ name: 'match_score', type: 'int', default: 85 })
  matchScore: number;

  @Column({ name: 'suggested_meeting_point', type: 'jsonb', nullable: true })
  suggestedMeetingPoint: Record<string, any> | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  messages: Array<{
    id: string;
    senderId: string;
    senderName: string;
    content: string;
    createdAt: string;
  }>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
