import * as crypto from 'crypto';
import axios from 'axios';
import { ConfigService } from '@nestjs/config';
import { DokuService } from './doku.service';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 1024,
});
const env = {
  DOKU_CLIENT_ID: 'BRN-1',
  DOKU_SECRET_KEY: 'SK-test',
  DOKU_PRIVATE_KEY: privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString(),
  DOKU_MERCHANT_ID: 'MALL-1',
  DOKU_TERMINAL_ID: 'A01',
  DOKU_POSTAL_CODE: '25111',
};

describe('DokuService SNAP QRIS', () => {
  const pending = {
    id: 'trx-1',
    partnerReferenceNo: 'GATE1',
    referenceNo: 'DOKU-REF-1',
    amount: 2000,
    status: 'PENDING',
    gateDeviceId: 'gate-1',
  };
  let postSpy: jest.SpiedFunction<typeof axios.post>;
  let prisma: {
    transaction: { findUnique: jest.Mock; updateMany: jest.Mock };
  };
  let gate: { emitPaymentStatus: jest.Mock; openGateForTransaction: jest.Mock };
  let service: DokuService;

  beforeEach(() => {
    postSpy = jest
      .spyOn(axios, 'post')
      .mockResolvedValueOnce({ data: { accessToken: 'token-1', expiresIn: '900' } })
      .mockResolvedValueOnce({
        data: {
          latestTransactionStatus: '00',
          amount: { value: '2000.00', currency: 'IDR' },
        },
      });
    prisma = {
      transaction: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(pending)
          .mockResolvedValueOnce({ ...pending, status: 'SUCCESS' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    gate = { emitPaymentStatus: jest.fn(), openGateForTransaction: jest.fn() };
    service = new DokuService(
      prisma as never,
      {} as never,
      gate as never,
      new ConfigService(env),
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('signs token and query requests as SNAP requires', async () => {
    await service.inquiry('GATE1');

    // Built from DOKU's documented formulas, independently of the service code
    const [, , tokenConfig] = postSpy.mock.calls[0];
    const tokenHeaders = tokenConfig!.headers as Record<string, string>;
    expect(
      crypto.verify(
        'RSA-SHA256',
        Buffer.from(`BRN-1|${tokenHeaders['X-TIMESTAMP']}`),
        publicKey,
        Buffer.from(tokenHeaders['X-SIGNATURE'], 'base64'),
      ),
    ).toBe(true);

    const [url, body, queryConfig] = postSpy.mock.calls[1];
    const headers = queryConfig!.headers as Record<string, string>;
    const path = '/snap-adapter/b2b/v1.0/qr/qr-mpm-query';
    const bodyHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(body))
      .digest('hex');
    expect(url).toBe(`https://api-sandbox.doku.com${path}`);
    expect(headers['X-SIGNATURE']).toBe(
      crypto
        .createHmac('sha512', 'SK-test')
        .update(`POST:${path}:token-1:${bodyHash}:${headers['X-TIMESTAMP']}`)
        .digest('base64'),
    );
    expect(headers['CHANNEL-ID']).toBe('H2H');
  });

  it('marks a paid QR successful, notifies the web and opens the gate', async () => {
    await service.inquiry('GATE1');

    expect(prisma.transaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'SUCCESS' }),
      }),
    );
    expect(gate.emitPaymentStatus).toHaveBeenCalledWith(
      expect.objectContaining({ partnerReferenceNo: 'GATE1', status: 'SUCCESS' }),
    );
    expect(gate.openGateForTransaction).toHaveBeenCalledWith('gate-1', 'trx-1');
  });
});
