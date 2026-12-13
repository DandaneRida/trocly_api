import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  OneToMany,
  CreateDateColumn,
  type Relation,
} from 'typeorm';
import { City } from '../cities/city.entity';
import { Listing } from '../listings/listing.entity';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true, name: 'whatsapp_number' })
  whatsappNumber: string;

  @Column({ type: 'varchar', length: 255, unique: true, nullable: true })
  email: string | null;

  @Column({ name: 'password_hash', type: 'text', nullable: true, select: false })
  passwordHash: string | null;

  @Column({ name: 'whatsapp_verified', type: 'boolean', default: false })
  whatsappVerified: boolean;

  @Column({ type: 'varchar', length: 32, default: 'user' })
  role: string;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  @Column({ name: 'display_name' })
  displayName: string;

  @Column({ nullable: true })
  photo: string;

  @ManyToOne(() => City, (city) => city.users)
  @JoinColumn({ name: 'main_city_id' })
  city: Relation<City>;

  @OneToMany(() => Listing, (listing: Listing) => listing.user)
  listings: Relation<Listing>[];

  @CreateDateColumn({
    name: 'created_at',
    type: 'timestamptz',
    default: () => 'CURRENT_TIMESTAMP',
  })
  createdAt: Date;
}
