import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './user.entity';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private usersRepository: Repository<User>,
  ) {}

  async findById(id: string): Promise<User | null> {
    return this.usersRepository.findOne({
      where: { id },
      relations: { city: true },
    });
  }

  async findByWhatsapp(whatsappNumber: string): Promise<User | null> {
    return this.usersRepository.findOne({
      where: { whatsappNumber },
      relations: { city: true },
    });
  }

  async findByEmail(email: string): Promise<User | null> {
    const clean = (email || '').trim().toLowerCase();
    if (!clean) return null;
    return this.usersRepository.findOne({
      where: { email: clean },
      relations: { city: true },
    });
  }

  async create(userData: Partial<User>): Promise<User> {
    const user = this.usersRepository.create(userData);
    return this.usersRepository.save(user);
  }

  async save(user: User): Promise<User> {
    return this.usersRepository.save(user);
  }
}
