import { Test, TestingModule } from '@nestjs/testing';
import { TransactionService } from './transaction.service';
import { PrismaService } from '../prisma/prisma.service';

describe('TransactionService', () => {
  let service: TransactionService;
  const prisma = {
    transaction: {
      findMany: jest.fn(),
      count: jest.fn(),
    },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TransactionService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<TransactionService>(TransactionService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('filters transactions by status', async () => {
    prisma.transaction.findMany.mockResolvedValue([]);
    prisma.transaction.count.mockResolvedValue(0);

    await service.findAll(1, 20, 'SUCCESS', '2026-12-01', '2026-12-31');

    const where = {
      createdAt: {
        gte: new Date(2026, 11, 1),
        lte: new Date(2026, 11, 31, 23, 59, 59, 999),
      },
      status: 'SUCCESS',
    };
    expect(prisma.transaction.findMany).toHaveBeenCalledWith({
      where,
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 20,
    });
    expect(prisma.transaction.count).toHaveBeenCalledWith({ where });
  });

  it('defaults the period to today', async () => {
    prisma.transaction.findMany.mockResolvedValue([]);
    prisma.transaction.count.mockResolvedValue(0);

    await service.findAll(1, 20);

    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    expect(prisma.transaction.count).toHaveBeenCalledWith({
      where: { createdAt: { gte: start, lte: end } },
    });
  });

  it('rejects an invalid date', async () => {
    await expect(service.findAll(1, 20, undefined, '19-12-2026')).rejects.toThrow(
      'Invalid startDate',
    );
  });

  it('exports transactions within the period', async () => {
    prisma.transaction.findMany.mockResolvedValue([]);

    await service.exportExcel('2026-12-01', '2026-12-31');

    expect(prisma.transaction.findMany).toHaveBeenCalledWith({
      where: {
        createdAt: {
          gte: new Date(2026, 11, 1),
          lte: new Date(2026, 11, 31, 23, 59, 59, 999),
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('rejects an unknown status', async () => {
    await expect(service.findAll(1, 20, 'PAID')).rejects.toThrow(
      'Invalid status',
    );
  });
});
