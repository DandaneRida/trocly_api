import { Type } from 'class-transformer';
import {
  IsArray,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateListingDto {
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @IsString()
  @MaxLength(80)
  category!: string;

  @IsString()
  @MaxLength(40)
  condition!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  estimatedValue: number = 0;

  @Type(() => Number)
  @IsNumber()
  cityId!: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  photos?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(120)
  neighborhood?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  lat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  lng?: number;

  @IsOptional()
  @IsObject()
  attributes?: Record<string, any>;
}

export class UpdateListingDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  condition?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  estimatedValue?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  cityId?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  photos?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(120)
  neighborhood?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  lat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  lng?: number;

  @IsOptional()
  @IsObject()
  attributes?: Record<string, any>;
}

export class AiChatRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000000)
  audioBase64?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  audioMimeType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000000)
  imageBase64?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  imageMimeType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  userCity?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  userCityId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  userLat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  userLng?: number;

  @IsOptional()
  @IsArray()
  history?: Array<{ role?: string; text?: string }>;
}
