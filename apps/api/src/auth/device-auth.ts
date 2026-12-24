import { type CanActivate, type ExecutionContext, Inject, Injectable, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from 'jose';
import { API_CONFIG, type ApiConfig } from '../config.js';

export interface DeviceIdentity {
  deviceId: string;
  tenantId: string;
  profile: 'shop' | 'collector';
  collectorUserId: string | null;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);

/** The tenant and the device come from the signed token and from nowhere else. */
export function identityFromClaims(claims: JWTPayload): DeviceIdentity | null {
  const { sub, shop_tenant_id: shop, collector_tenant_id: collector, collector_user_id: user } = claims;
  if (!isUuid(sub)) return null;
  if (isUuid(shop) && collector === undefined && user === undefined) return { deviceId: sub, tenantId: shop, profile: 'shop', collectorUserId: null };
  if (isUuid(collector) && isUuid(user) && shop === undefined) return { deviceId: sub, tenantId: collector, profile: 'collector', collectorUserId: user };
  return null;
}

@Injectable()
export class DeviceAuthGuard implements CanActivate {
  private readonly keys: ReturnType<typeof createRemoteJWKSet>;

  constructor(@Inject(API_CONFIG) config: ApiConfig) {
    this.keys = createRemoteJWKSet(new URL(config.jwksUrl));
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; device?: DeviceIdentity }>();
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException({ code: 'TOKEN_MISSING' });
    try {
      const { payload } = await jwtVerify(token, this.keys, { audience: 'aqsati-sync', algorithms: ['EdDSA'], requiredClaims: ['exp', 'sub'] });
      const identity = identityFromClaims(payload);
      if (!identity) throw new UnauthorizedException({ code: 'TOKEN_INVALID' });
      request.device = identity;
      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      // The key server being down is our problem, not a bad token.
      if (!(error instanceof errors.JOSEError) || error instanceof errors.JWKSTimeout) throw error;
      throw new UnauthorizedException({ code: error instanceof errors.JWTExpired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID' });
    }
  }
}

export const Device = createParamDecorator((_data: unknown, context: ExecutionContext) => context.switchToHttp().getRequest<{ device: DeviceIdentity }>().device);
