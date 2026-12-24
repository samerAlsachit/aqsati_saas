import 'reflect-metadata';
import { Controller, type DynamicModule, Get, Module, type LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DeviceAuthGuard } from './auth/device-auth.js';
import { API_CONFIG, type ApiConfig } from './config.js';
import { BalancesService } from './contracts/balances.service.js';
import { ContractsService } from './contracts/contracts.service.js';
import { CustomersService } from './customers/customers.service.js';
import { Database } from './db/database.js';
import { InventoryService } from './inventory/inventory.service.js';
import { PaymentsService } from './payments/payments.service.js';
import { ReviewsService } from './reviews/reviews.service.js';
import { SyncController } from './sync/sync.controller.js';
import { SyncService } from './sync/sync.service.js';

@Controller('health')
class HealthController {
  constructor(private readonly database: Database) {}

  @Get()
  async check(): Promise<{ status: 'ok' }> {
    await this.database.ping();
    return { status: 'ok' };
  }
}

@Module({})
class AppModule {
  static with(config: ApiConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, SyncController],
      providers: [
        { provide: API_CONFIG, useValue: config },
        Database, DeviceAuthGuard, SyncService, ReviewsService, CustomersService, InventoryService, BalancesService, PaymentsService, ContractsService,
      ],
    };
  }
}

export { Database, PaymentsService };
export type { ApiConfig };

export async function createApp(config: ApiConfig, logger?: LoggerService | false): Promise<NestFastifyApplication> {
  // Large enough for a purchase with thousands of serial numbers.
  const adapter = new FastifyAdapter({ bodyLimit: 8 * 1024 * 1024 });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule.with(config), adapter, logger === undefined ? {} : { logger });
  app.enableShutdownHooks();
  return app;
}
