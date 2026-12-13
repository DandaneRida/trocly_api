import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateOfferDto {
  @IsString()
  @MinLength(1)
  targetListingId!: string;

  @IsArray()
  @IsString({ each: true })
  offeringListingIds!: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  soulte?: number;

  @IsOptional()
  @IsBoolean()
  soultePossible?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;
}

export class CreateCounterOfferDto {
  @IsArray()
  @IsString({ each: true })
  counterListingIds!: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  counterSoulte?: number;

  @IsOptional()
  @IsBoolean()
  soultePossible?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;
}
