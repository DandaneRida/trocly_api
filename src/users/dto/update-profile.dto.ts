import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  cityId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  photo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  whatsappNumber?: string;
}
