import { jest } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { AiBarterAssistantService } from './ai-barter-assistant.service';
import { ListingStatus } from './listing.entity';

describe('AiBarterAssistantService (Darija / Arabic / French barter search)', () => {
  const sampleListings = [
    {
      id: 'l-casa-cap',
      title: 'Casquette Nike noire',
      titleAr: 'قبعة نايك سوداء',
      description: 'Très bon état',
      descriptionAr: 'حالة جيدة جداً',
      category: 'Vêtements',
      condition: 'tres_bon',
      status: ListingStatus.ACTIVE,
      photos: ['https://example.com/cap1.jpg'],
      attributes: { wishes: ['Livre'], lat: 33.5731, lng: -7.5898 },
      wishesAr: ['كتاب'],
      city: { id: 4, name: 'Casablanca' },
      user: { id: 'u-2', displayName: 'Youssef' },
    },
    {
      id: 'l-meknes-cap',
      title: 'Casquette Adidas vintage',
      titleAr: 'قبعة أديداس',
      description: 'Échange à Hamria',
      descriptionAr: 'مقايضة في حمرية',
      category: 'Vêtements',
      condition: 'comme_neuf',
      status: ListingStatus.ACTIVE,
      photos: ['https://example.com/cap2.jpg'],
      attributes: { wishes: ['Écouteurs'], lat: 33.895, lng: -5.548 },
      wishesAr: ['سماعات'],
      city: { id: 1, name: 'Meknès' },
      user: { id: 'u-1', displayName: 'Salma' },
    },
    {
      id: 'l-meknes-bike',
      title: 'Vélo VTT Rockrider',
      titleAr: 'دراجة جبلية',
      description: 'Bon état',
      descriptionAr: 'حالة جيدة',
      category: 'Sport',
      condition: 'bon',
      status: ListingStatus.ACTIVE,
      photos: [],
      attributes: { wishes: ['Montre'] },
      wishesAr: ['ساعة'],
      city: { id: 1, name: 'Meknès' },
      user: { id: 'u-3', displayName: 'Karim' },
    },
  ];

  let service: AiBarterAssistantService;

  beforeEach(() => {
    const mockRepo: any = {
      find: jest.fn(async () => sampleListings),
    };
    service = new AiBarterAssistantService(mockRepo);
  });

  it('finds nearby casquettes in French and prioritizes user city first', async () => {
    const res = await service.chat({
      message: 'Je veux troquer avec une casquette proche de moi',
      userCity: 'Meknès',
      userLat: 33.8935,
      userLng: -5.5473,
    });

    expect(res.language).toBe('fr');
    expect(res.listings).toHaveLength(2);
    expect(res.listings[0].id).toBe('l-meknes-cap');
    expect(res.listings[0].sameCity).toBe(true);
    expect(res.listings[0].distanceKm).toBeLessThan(2);
    expect(res.reply).toContain('Meknès');
  });

  it('understands Moroccan Darija in Arabic script ("بغيت نبدل مع شي كاسكيطة قريبة ليا") and replies in Darija', async () => {
    const res = await service.chat({
      message: 'بغيت نبدل مع شي كاسكيطة قريبة ليا',
      userCity: 'Meknès',
    });

    expect(res.language).toBe('darija');
    expect(res.listings).toHaveLength(2);
    expect(res.listings[0].id).toBe('l-meknes-cap');
    expect(res.reply).toContain('مكناس');
  });

  it('understands Latin Darija / Arabizi ("bghit ntroki m3a pikala f meknes")', async () => {
    const res = await service.chat({
      message: 'bghit ntroki m3a pikala f meknes',
      userCity: 'Casablanca',
    });

    expect(res.language).toBe('darija');
    expect(res.effectiveCity).toBe('Meknès');
    expect(res.listings).toHaveLength(1);
    expect(res.listings[0].id).toBe('l-meknes-bike');
  });

  it('understands Modern Standard Arabic ("أريد مقايضة قبعة في الدار البيضاء")', async () => {
    const res = await service.chat({
      message: 'أريد مقايضة قبعة في الدار البيضاء',
      userCity: 'Meknès',
    });

    expect(res.language).toBe('ar');
    expect(res.effectiveCity).toBe('Casablanca');
    expect(res.listings[0].id).toBe('l-casa-cap');
    expect(res.reply).toContain('الدار البيضاء');
  });

  it('rejects empty payload without message or audio', async () => {
    await expect(service.chat({})).rejects.toBeInstanceOf(BadRequestException);
  });
});
