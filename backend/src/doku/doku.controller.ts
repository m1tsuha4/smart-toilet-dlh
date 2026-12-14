import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody } from '@nestjs/swagger';
import { DokuService } from './doku.service';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { RolesGuard } from 'src/auth/guard/roles.guard';
import { JwtAuthGuard } from 'src/auth/guard/jwt-guard.auth';

@Controller('doku')
export class DokuController {
  constructor(private readonly dokuService: DokuService) {}

  @Post('generate-qr')
  @ApiBody({
    required: false,
    schema: {
      type: 'object',
      properties: { deviceCode: { type: 'string', example: 'GATE-001' } },
    },
  })
  generateQR(@Body('deviceCode') deviceCode?: string) {
    return this.dokuService.generateQR(deviceCode);
  }

  @Post('inquiry')
  @ApiBody({ schema: { example: { partnerReferenceNo: 'GATE1234567890' } } })
  inquiry(@Body('partnerReferenceNo') partnerReferenceNo: string) {
    return this.dokuService.inquiry(partnerReferenceNo);
  }

  @Post('test/success-payment')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('VENDOR')
  testSuccessPayment() {
    return this.dokuService.simulateSuccessPayment();
  }
}
