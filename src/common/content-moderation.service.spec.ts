import { BadRequestException } from '@nestjs/common';
import { ContentModerationService } from './content-moderation.service';

describe('ContentModerationService (anti-sale & anti-spam rules)', () => {
  let service: ContentModerationService;

  beforeEach(() => {
    service = new ContentModerationService();
  });

  it('blocks cash-sale listing in French with price in DH', async () => {
    const verdict = await service.evaluateContent({
      title: 'iPhone 13 à vendre 4500 DH',
      description: 'Prix fixe non négociable',
      context: 'listing',
    });
    expect(verdict.safe).toBe(false);
    expect(verdict.category).toBe('cash_sale_spam');
  });

  it('blocks cash-sale listing in Arabic', async () => {
    const verdict = await service.evaluateContent({
      title: 'هاتف للبيع 2500 درهم',
      context: 'listing',
    });
    expect(verdict.safe).toBe(false);
    expect(verdict.category).toBe('cash_sale_spam');
  });

  it('blocks phone number spam in listing description', async () => {
    const verdict = await service.evaluateContent({
      title: 'Vélo VTT Rockrider',
      description: 'Appelez-moi au 06 12 34 56 78 ou +212612345678',
      context: 'listing',
    });
    expect(verdict.safe).toBe(false);
    expect(verdict.category).toBe('contact_spam');
  });

  it('allows legitimate barter listing without prices or phone numbers', async () => {
    const verdict = await service.evaluateContent({
      title: 'Casque Sony WH-1000XM4',
      description: 'Très bon état, échange contre tablette ou soulte possible',
      wishes: ['iPad', 'Montre connectée'],
      context: 'listing',
    });
    expect(verdict.safe).toBe(true);
    expect(verdict.category).toBe('safe');
  });

  it('throws BadRequestException via assertContentSafe on cash sale spam', async () => {
    await expect(
      service.assertContentSafe({
        title: 'PS5 à vendre 5000 MAD',
        context: 'listing',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
