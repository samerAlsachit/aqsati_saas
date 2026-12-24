import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import type { OperationResponse } from '@aqsati/contracts';
import { Device, DeviceAuthGuard, type DeviceIdentity } from '../auth/device-auth.js';
import { SyncService } from './sync.service.js';

@Controller('v1/sync')
@UseGuards(DeviceAuthGuard)
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Post('operations')
  @HttpCode(200)
  async receive(@Device() device: DeviceIdentity, @Body() body: unknown): Promise<OperationResponse & { server_time: string }> {
    const response = await this.sync.receive(device, body);
    // Lets the device measure its clock. It is not part of the stored response.
    return { ...response, server_time: new Date().toISOString() };
  }
}
