import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { exportJWK, generateKeyPair, importJWK, SignJWT, type JWK } from 'jose';
import { devDir } from './env.js';

export const AUDIENCE = 'aqsati-sync';

export interface DeviceClaims {
  deviceId: string;
  tenantId: string;
  profile: 'shop' | 'collector';
  canHoldCosts?: boolean;
  collectorUserId?: string;
}

/** Signs device tokens the way the phase 2 login will. The API and PowerSync only ever see the public key. */
export class DevSigner {
  private constructor(
    private readonly privateJwk: JWK,
    readonly publicJwk: JWK,
  ) {}

  static async load(file = path.join(devDir, 'signing-key.json')): Promise<DevSigner> {
    if (!existsSync(file)) {
      const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
      const kid = `dev-${Date.now()}`;
      const make = async (key: CryptoKey) => ({ ...(await exportJWK(key)), kid, alg: 'EdDSA', use: 'sig' });
      writeFileSync(file, JSON.stringify({ private: await make(pair.privateKey), public: await make(pair.publicKey) }), { mode: 0o600 });
    }
    const keys = JSON.parse(readFileSync(file, 'utf8')) as { private: JWK; public: JWK };
    return new DevSigner(keys.private, keys.public);
  }

  /** `claims` go into the token as they are, so tests can also forge wrong ones. */
  async sign(subject: string, claims: Record<string, unknown>, lifetime = '15m'): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA', kid: this.privateJwk.kid! })
      .setSubject(subject)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(lifetime)
      .sign(await importJWK(this.privateJwk, 'EdDSA'));
  }

  signDevice(device: DeviceClaims, lifetime?: string): Promise<string> {
    const claims =
      device.profile === 'shop'
        ? { shop_tenant_id: device.tenantId, ...(device.canHoldCosts ? { cost_tenant_id: device.tenantId } : {}) }
        : { collector_tenant_id: device.tenantId, collector_user_id: device.collectorUserId };
    return this.sign(device.deviceId, claims, lifetime);
  }
}
