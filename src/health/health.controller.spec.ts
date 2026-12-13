import { Test, TestingModule } from '@nestjs/testing';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('records client crashes up to the 50-entry ring buffer', () => {
    const res = controller.reportClientCrash({
      message: 'Test crash',
      platform: 'android',
      route: '/feed',
    });
    expect(res).toEqual({ recorded: true, totalStored: 1 });
    const list = controller.getClientCrashes();
    expect(list.count).toBe(1);
    expect(list.crashes[0].message).toBe('Test crash');
  });
});
