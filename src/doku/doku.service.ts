import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { isAxiosError } from 'axios';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { DashboardService } from '../dashboard/dashboard.service';
import { GateService } from '../gate/gate.service';

const QR_LIFETIME_MINUTES = 15;

type DokuKey =
  | 'DOKU_CLIENT_ID'
  | 'DOKU_SECRET_KEY'
  | 'DOKU_PRIVATE_KEY'
  | 'DOKU_MERCHANT_ID'
  | 'DOKU_TERMINAL_ID'
  | 'DOKU_POSTAL_CODE';

/**
 * DOKU QRIS MPM via SNAP Direct API, same flow as BriService.
 * Docs: https://developers.doku.com/accept-payments/direct-api/snap/integration-guide/qris
 */
@Injectable()
export class DokuService {
  private readonly logger = new Logger(DokuService.name);
  private readonly baseUrl: string;
  private accessToken: string | null = null;
  private accessTokenExpiredAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboardService: DashboardService,
    private readonly gateService: GateService,
    private readonly config: ConfigService,
  ) {
    this.baseUrl =
      this.config.get<string>('DOKU_ENV') === 'production'
        ? 'https://api.doku.com'
        : 'https://api-sandbox.doku.com';
  }

  async generateQR(deviceCode?: string) {
    const gateDevice = await this.gateService.resolveDevice(deviceCode);
    const qrAmount = await this.dashboardService.getQrAmount();
    const partnerReferenceNo = `GATE${Date.now()}${crypto.randomInt(100000, 999999)}`;
    const expiredAt = new Date(Date.now() + QR_LIFETIME_MINUTES * 60 * 1000);
    const terminalId = this.required('DOKU_TERMINAL_ID');

    const response = await this.post('/snap-adapter/b2b/v1.0/qr/qr-mpm-generate', {
      partnerReferenceNo,
      amount: { value: qrAmount.toFixed(2), currency: 'IDR' },
      merchantId: this.required('DOKU_MERCHANT_ID'),
      terminalId,
      validityPeriod: this.formatTimestamp(expiredAt),
      additionalInfo: {
        postalCode: this.required('DOKU_POSTAL_CODE'),
        feeType: '1',
      },
    });

    const referenceNo = this.getString(response, 'referenceNo');
    const qrContent = this.getString(response, 'qrContent');
    if (!referenceNo || !qrContent) {
      this.logger.error(`DOKU generate QR: ${JSON.stringify(response)}`);
      throw new BadGatewayException(
        `DOKU tidak mengembalikan QRIS: ${this.getString(response, 'responseMessage') ?? 'unknown'}`,
      );
    }

    const transaction = await this.prisma.transaction.create({
      data: {
        partnerReferenceNo,
        referenceNo,
        amount: qrAmount,
        status: 'PENDING',
        qrContent,
        terminalId,
        gateDeviceId: gateDevice.id,
        expiredAt,
      },
    });

    return {
      ...response,
      transactionId: transaction.id,
      transactionStatus: transaction.status,
      gateDeviceCode: gateDevice.deviceCode,
    };
  }

  async inquiry(partnerReferenceNo: string) {
    const transaction = await this.prisma.transaction.findUnique({
      where: { partnerReferenceNo },
    });
    if (!transaction) {
      throw new NotFoundException('Transaction not found');
    }
    if (transaction.status !== 'PENDING') {
      return transaction;
    }

    const response = await this.post('/snap-adapter/b2b/v1.0/qr/qr-mpm-query', {
      originalReferenceNo: transaction.referenceNo,
      originalPartnerReferenceNo: transaction.partnerReferenceNo,
      serviceCode: '47',
      merchantId: this.required('DOKU_MERCHANT_ID'),
    });

    const amount = response.amount as { value?: unknown } | undefined;
    if (
      amount?.value !== undefined &&
      Number(amount.value).toFixed(2) !== Number(transaction.amount).toFixed(2)
    ) {
      throw new BadRequestException('Inquiry amount does not match transaction');
    }

    return this.applyPaymentStatus(
      transaction,
      this.getString(response, 'latestTransactionStatus'),
    );
  }

  async simulateSuccessPayment() {
    const transaction = await this.prisma.transaction.findFirst({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    });
    if (!transaction) {
      throw new NotFoundException('No pending transaction found to simulate');
    }

    const updateResult = await this.prisma.transaction.updateMany({
      where: { id: transaction.id, status: 'PENDING' },
      data: {
        status: 'SUCCESS',
        paidAt: new Date(),
        note: 'TEST ONLY: Success payment simulated.',
      },
    });
    if (updateResult.count === 0) {
      throw new ConflictException(
        'Only pending transactions can be marked as a test success payment',
      );
    }

    const updatedTransaction = await this.prisma.transaction.findUnique({
      where: { id: transaction.id },
    });
    if (!updatedTransaction) {
      throw new NotFoundException('Transaction not found');
    }

    await this.notifySuccessfulPayment(updatedTransaction);
    return updatedTransaction;
  }

  private async applyPaymentStatus(
    transaction: { partnerReferenceNo: string; status: string },
    statusCode?: string,
  ) {
    const status = statusCode ? this.mapTransactionStatus(statusCode) : undefined;
    if (!status || status === transaction.status) {
      return transaction;
    }

    const updateResult = await this.prisma.transaction.updateMany({
      where: {
        partnerReferenceNo: transaction.partnerReferenceNo,
        status: status === 'SUCCESS' ? { not: 'SUCCESS' } : 'PENDING',
      },
      data: {
        status,
        ...(status === 'SUCCESS' ? { paidAt: new Date() } : {}),
      },
    });

    const updatedTransaction = await this.prisma.transaction.findUnique({
      where: { partnerReferenceNo: transaction.partnerReferenceNo },
    });
    if (!updatedTransaction || updateResult.count === 0) {
      return updatedTransaction ?? transaction;
    }

    if (status === 'SUCCESS') {
      await this.notifySuccessfulPayment(updatedTransaction);
    }
    return updatedTransaction;
  }

  private async notifySuccessfulPayment(transaction: {
    partnerReferenceNo: string;
    id: string;
    amount: unknown;
    gateDeviceId: string | null;
  }) {
    this.gateService.emitPaymentStatus({
      partnerReferenceNo: transaction.partnerReferenceNo,
      transactionId: transaction.id,
      status: 'SUCCESS',
      amount: Number(transaction.amount).toFixed(2),
    });
    await this.gateService.openGateForTransaction(
      transaction.gateDeviceId,
      transaction.id,
    );
  }

  // SNAP latestTransactionStatus codes, same as BRI
  private mapTransactionStatus(
    statusCode: string,
  ): 'SUCCESS' | 'PENDING' | 'FAILED' | 'CANCELLED' | undefined {
    switch (statusCode) {
      case '00':
        return 'SUCCESS';
      case '01':
      case '02':
      case '03':
        return 'PENDING';
      case '05':
        return 'CANCELLED';
      case '06':
        return 'FAILED';
      default:
        return undefined;
    }
  }

  private async getAccessToken(): Promise<string> {
    // Buffer 30 detik sebelum expired
    if (this.accessToken && Date.now() < this.accessTokenExpiredAt - 30_000) {
      return this.accessToken;
    }

    const clientId = this.required('DOKU_CLIENT_ID');
    const timestamp = this.formatTimestamp(new Date());
    const signature = crypto
      .createSign('RSA-SHA256')
      .update(`${clientId}|${timestamp}`)
      .sign(this.required('DOKU_PRIVATE_KEY'), 'base64');

    const data = await this.send('/authorization/v1/access-token/b2b', {
      body: { grantType: 'client_credentials' },
      headers: {
        'X-CLIENT-KEY': clientId,
        'X-TIMESTAMP': timestamp,
        'X-SIGNATURE': signature,
      },
    });

    const accessToken = this.getString(data, 'accessToken');
    if (!accessToken) {
      throw new BadGatewayException(
        `Gagal mendapatkan DOKU access token: ${this.getString(data, 'responseMessage') ?? 'unknown'}`,
      );
    }
    this.accessToken = accessToken;
    this.accessTokenExpiredAt =
      Date.now() + Number(data.expiresIn ?? 900) * 1000;
    return accessToken;
  }

  /** Transactional SNAP call with symmetric HMAC-SHA512 signature. */
  private async post(endpoint: string, body: Record<string, unknown>) {
    const accessToken = await this.getAccessToken();
    const timestamp = this.formatTimestamp(new Date());
    const bodyHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(body))
      .digest('hex')
      .toLowerCase();
    const signature = crypto
      .createHmac('sha512', this.required('DOKU_SECRET_KEY'))
      .update(`POST:${endpoint}:${accessToken}:${bodyHash}:${timestamp}`)
      .digest('base64');

    return this.send(endpoint, {
      body,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-PARTNER-ID': this.required('DOKU_CLIENT_ID'),
        'X-EXTERNAL-ID': `${Date.now()}${crypto.randomInt(100000, 999999)}`,
        'X-TIMESTAMP': timestamp,
        'X-SIGNATURE': signature,
        'CHANNEL-ID': 'H2H',
      },
    });
  }

  private async send(
    endpoint: string,
    request: { body: Record<string, unknown>; headers: Record<string, string> },
  ): Promise<Record<string, unknown>> {
    try {
      const response = await axios.post(`${this.baseUrl}${endpoint}`, request.body, {
        headers: { 'Content-Type': 'application/json', ...request.headers },
        timeout: 15_000,
      });
      return response.data as Record<string, unknown>;
    } catch (error) {
      const data = isAxiosError(error) ? error.response?.data : undefined;
      this.logger.error(
        `DOKU ${endpoint} gagal: ${data ? JSON.stringify(data) : (error as Error).message}`,
      );
      const message =
        data && typeof data === 'object' && 'responseMessage' in data
          ? String(data.responseMessage)
          : (error as Error).message;
      throw new BadGatewayException(`DOKU: ${message}`);
    }
  }

  /** YYYY-MM-DDTHH:mm:ss+07:00 (Jakarta), as SNAP requires. */
  private formatTimestamp(date: Date): string {
    const jakartaTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
    return jakartaTime.toISOString().slice(0, 19) + '+07:00';
  }

  // An empty key would sign with nothing, so never fall back
  private required(key: DokuKey): string {
    const value = this.config.get<string>(key)?.trim();
    if (!value) throw new InternalServerErrorException(`${key} belum diisi`);
    return value;
  }

  private getString(payload: Record<string, unknown>, key: string) {
    return typeof payload[key] === 'string' ? payload[key] : undefined;
  }
}
