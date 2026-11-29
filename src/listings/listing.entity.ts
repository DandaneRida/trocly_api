import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  Index,
  CreateDateColumn,
  UpdateDateColumn,
  type Relation,
} from 'typeorm';
import { User } from '../users/user.entity';
import { City } from '../cities/city.entity';

export enum ListingStatus {
  PENDING_REVIEW = 'pending_review',
  ACTIVE = 'active',
  REJECTED = 'rejected',
  EXCHANGED = 'exchanged',
  UNAVAILABLE = 'unavailable',
  ARCHIVED = 'archived',
}

@Entity('listings')
@Index(
  'IDX_UNIQUE_ACTIVE_LISTING',
  ['user', 'title', 'category', 'condition', 'estimatedValue', 'city'],
  { unique: true, where: "status = 'active'" },
)
export class Listing {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  title: string;

  @Column({ name: 'title_ar', type: 'text', nullable: true })
  titleAr: string | null;

  @Column({ nullable: true })
  description: string;

  @Column({ name: 'description_ar', type: 'text', nullable: true })
  descriptionAr: string | null;

  @Column({ name: 'wishes_ar', type: 'text', array: true, nullable: true })
  wishesAr: string[] | null;

  @Column()
  category: string;

  @Column()
  condition: string;

  @Column({ name: 'estimated_value', type: 'decimal', precision: 10, scale: 2 })
  estimatedValue: number;

  @Column({
    type: 'enum',
    enum: ListingStatus,
    default: ListingStatus.PENDING_REVIEW,
  })
  status: ListingStatus;

  @Column({ name: 'rejection_reason', type: 'text', nullable: true })
  rejectionReason: string | null;

  // Array of photo URLs
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  photos: string[];

  // JSONB for flexible attributes
  @Column({ type: 'jsonb', default: {} })
  attributes: Record<string, any>;

  @ManyToOne(() => User, (user) => user.listings)
  @JoinColumn({ name: 'user_id' })
  user: Relation<User>;

  @ManyToOne(() => City, (city) => city.listings)
  @JoinColumn({ name: 'city_id' })
  city: Relation<City>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
