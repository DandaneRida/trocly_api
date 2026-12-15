import { jest } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { AiBarterAssistantService } from './ai-barter-assistant.service';
import { ListingStatus } from './listing.entity';

describe('AiBarterAssistantService (Darija / Arabic / French strict barter search)', () => {
  const sampleListings = [
    {
      id: 'l-sony-headphones',
      title: 'Casque Sony WH-1000XM4 réduction de bruit',
      titleAr: 'سماعات سوني بلوتوث',
      description: 'Très bon état',
      descriptionAr: 'حالة جيدة جداً',
      category: 'Électronique',
      condition: 'tres_bon',
      status: ListingStatus.ACTIVE,
      photos: ['https://example.com/sony.jpg'],
      attributes: { wishes: ['Tablette', 'Casquette'], lat: 33.895, lng: -5.548 },
      wishesAr: ['لوحة', 'قبعة'],
      city: { id: 1, name: 'Meknès' },
      user: { id: 'u-1', displayName: 'Salma' },
    },
    {
      id: 'l-zara-jacket',
      title: 'Veste Zara en cuir',
      titleAr: 'سترة زارا جلدية',
      description: 'Taille M, propre',
      descriptionAr: 'مقاس متوسط',
      category: 'Vêtements',
      condition: 'comme_neuf',
      status: ListingStatus.ACTIVE,
      photos: [],
      attributes: { wishes: ['Montre'], gender: 'femme', size: 'M', campus: 'ENSAM Meknès' },
      wishesAr: ['ساعة'],
      city: { id: 1, name: 'Meknès' },
      user: { id: 'u-2', displayName: 'Youssef' },
    },
    {
      id: 'l-men-jacket',
      title: 'Veste Nike sport',
      titleAr: 'سترة نايك رجالية',
      description: 'Taille XL',
      descriptionAr: 'مقاس كبير',
      category: 'Vêtements',
      condition: 'bon',
      status: ListingStatus.ACTIVE,
      photos: [],
      attributes: { wishes: ['Sac'], gender: 'homme', size: 'XL' },
      wishesAr: ['حقيبة'],
      city: { id: 1, name: 'Meknès' },
      user: { id: 'u-9', displayName: 'Amine' },
    },
    {
      id: 'l-meknes-bike',
      title: 'Vélo VTT Decathlon',
      titleAr: 'دراجة جبلية',
      description: 'Bon état',
      descriptionAr: 'حالة جيدة',
      category: 'Sport',
      condition: 'bon',
      status: ListingStatus.ACTIVE,
      photos: [],
      attributes: { wishes: ['Casque Sony Bluetooth'] },
      wishesAr: ['سماعات'],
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

  it('returns 0 listings (no false positives on Casque, wishes, or Vêtements category) when no casquette exists', async () => {
    const resDarija = await service.chat({
      message: 'بغيت نبدل مع شي كاسكيطة قريبة ليا',
      userCity: 'Meknès',
    });
    expect(resDarija.language).toBe('darija');
    expect(resDarija.listings).toHaveLength(0);
    expect(resDarija.reply).toContain('ما كاين حتى إعلان');

    const resFr = await service.chat({
      message: 'Je veux troquer avec une casquette proche de moi',
      userCity: 'Meknès',
    });
    expect(resFr.language).toBe('fr');
    expect(resFr.listings).toHaveLength(0);
    expect(resFr.reply).toContain('aucune annonce');
  });

  it('still finds Casque Sony when user searches for "كاسك" or "casque" (and does not match Velo whose wish mentions Casque)', async () => {
    const res = await service.chat({
      message: 'بغيت شي كاسك قريب ليا فمكناس',
      userCity: 'Meknès',
    });
    expect(res.listings).toHaveLength(1);
    expect(res.listings[0].id).toBe('l-sony-headphones');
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

  it('supports broad category queries like "شنو كاين للإلكترونيات قريب مني؟"', async () => {
    const res = await service.chat({
      message: 'شنو كاين للإلكترونيات قريب مني؟',
      userCity: 'Meknès',
    });

    expect(res.listings).toHaveLength(1);
    expect(res.listings[0].id).toBe('l-sony-headphones');
  });

  it('prioritizes same-city matches first when matching items exist across cities', async () => {
    const repoWithCaps: any = {
      find: jest.fn(async () => [
        {
          id: 'cap-casa',
          title: 'Casquette Nike noire',
          titleAr: 'قبعة نايك',
          description: '',
          category: 'Vêtements',
          condition: 'bon',
          status: ListingStatus.ACTIVE,
          photos: [],
          attributes: { lat: 33.5731, lng: -7.5898 },
          city: { id: 4, name: 'Casablanca' },
          user: { id: 'u-4', displayName: 'Omar' },
        },
        {
          id: 'cap-meknes',
          title: 'Casquette Adidas',
          titleAr: 'قبعة أديداس',
          description: '',
          category: 'Vêtements',
          condition: 'bon',
          status: ListingStatus.ACTIVE,
          photos: [],
          attributes: { lat: 33.895, lng: -5.548 },
          city: { id: 1, name: 'Meknès' },
          user: { id: 'u-5', displayName: 'Nadia' },
        },
      ]),
    };
    const svc = new AiBarterAssistantService(repoWithCaps);
    const res = await svc.chat({
      message: 'Je veux troquer avec une casquette proche de moi',
      userCity: 'Meknès',
      userLat: 33.8935,
      userLng: -5.5473,
    });

    expect(res.listings).toHaveLength(2);
    expect(res.listings[0].id).toBe('cap-meknes');
    expect(res.listings[0].sameCity).toBe(true);
  });

  it('filters fashion listings by gender (Femme vs Homme) and size (M vs XL)', async () => {
    const resFemme = await service.chat({
      message: 'Je cherche une veste femme taille M à Meknès',
      userCity: 'Meknès',
    });
    expect(resFemme.listings).toHaveLength(1);
    expect(resFemme.listings[0].id).toBe('l-zara-jacket');

    const resHomme = await service.chat({
      message: 'بغيت سترة ديال الرجال مقاس XL',
      userCity: 'Meknès',
    });
    expect(resHomme.listings).toHaveLength(1);
    expect(resHomme.listings[0].id).toBe('l-men-jacket');
  });

  it('filters campus listings when user asks for ENSAM', async () => {
    const resCampus = await service.chat({
      message: 'شنو كاين فـ ENSAM مكناس؟',
      userCity: 'Meknès',
    });
    expect(resCampus.listings.length).toBeGreaterThanOrEqual(1);
    expect(resCampus.listings[0].id).toBe('l-zara-jacket');
  });

  it('rejects empty payload without message or audio', async () => {
    await expect(service.chat({})).rejects.toBeInstanceOf(BadRequestException);
  });
});
