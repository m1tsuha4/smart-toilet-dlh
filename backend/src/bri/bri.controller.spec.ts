import { HttpException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { BriController, BriWebhookController } from './bri.controller';
import { BriService } from './bri.service';

describe('BriController', () => {
  let controller: BriController;
  let service: BriService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [BriController],
      providers: [
        {
          provide: BriService,
          useValue: {
            generateQR: jest.fn(),
            inquiry: jest.fn(),
            simulateSuccessPayment: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<BriController>(BriController);
    service = module.get<BriService>(BriService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should call generateQR on the service', async () => {
    await controller.generateQR('GATE-002');

    expect(service.generateQR).toHaveBeenCalledWith('GATE-002');
  });

  it('calls the test success-payment service operation without a reference', async () => {
    await controller.testSuccessPayment();

    expect(service.simulateSuccessPayment).toHaveBeenCalledWith();
  });
});

describe('BriWebhookController', () => {
  let controller: BriWebhookController;
  let service: { handleNotification: jest.Mock };

  beforeEach(() => {
    service = { handleNotification: jest.fn() };
    controller = new BriWebhookController(service as unknown as BriService);
  });

  it('passes the BRI webhook headers to the service', async () => {
    const body = { partnerReferenceNo: 'partner-ref' };
    const rawBody = Buffer.from(JSON.stringify(body));
    const request = { rawBody } as RawBodyRequest<Request>;
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.notify(
      body,
      request,
      response,
      'signature',
      'timestamp',
      'Bearer token',
      'partner-id',
      'external-id',
      'channel-id',
    );

    expect(service.handleNotification).toHaveBeenCalledWith(body, 'signature', {
      rawBody,
      timestamp: 'timestamp',
      authorization: 'Bearer token',
      partnerId: 'partner-id',
      externalId: 'external-id',
      channelId: 'channel-id',
    });
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it.each([
    [401, 'Invalid BRI webhook signature', '4015200', 'Unauthorized. Signature'],
    [409, 'Duplicate notification', '4095200', 'Conflict'],
  ])('maps HTTP %s webhook errors', async (
    status,
    message,
    responseCode,
    responseMessage,
  ) => {
    service.handleNotification.mockRejectedValue(
      new HttpException({ message }, status),
    );
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.notify({}, {} as RawBodyRequest<Request>, response);

    expect(response.status).toHaveBeenCalledWith(status);
    expect(response.json).toHaveBeenCalledWith({
      responseCode,
      responseMessage,
      additionalInfo: {},
    });
  });
});
