import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { GateModule } from '../gate/gate.module';
import { DokuController } from './doku.controller';
import { DokuService } from './doku.service';

@Module({
  imports: [PrismaModule, DashboardModule, GateModule],
  controllers: [DokuController],
  providers: [DokuService],
})
export class DokuModule {}
