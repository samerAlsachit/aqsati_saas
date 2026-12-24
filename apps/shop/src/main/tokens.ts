import type { TokenSource } from '@aqsati/shop-core';
import { z } from 'zod';

const answerSchema = z.object({ access_token: z.string().min(1), device_id: z.uuid(), api: z.url(), powersync: z.url() });

export class LinkError extends Error {
  constructor(readonly code: 'LINK_CODE_WRONG' | 'SERVER_UNREACHABLE') {
    super(code);
  }
}

/** Phase 1 stand-in: a link code instead of the login and device registration of phase 2. */
export async function requestToken(authUrl: string, linkCode: string): Promise<z.infer<typeof answerSchema>> {
  let response: Response;
  try {
    response = await fetch(new URL('/token', authUrl), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link_code: linkCode }), signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new LinkError('SERVER_UNREACHABLE');
  }
  if (response.status === 401) throw new LinkError('LINK_CODE_WRONG');
  if (!response.ok) throw new LinkError('SERVER_UNREACHABLE');
  return answerSchema.parse(await response.json());
}

/** Keeps a token until shortly before it ends, or until a server refuses it. */
export function tokenSource(authUrl: string, linkCode: string): TokenSource {
  let current: { token: string; expiresAt: number } | null = null;
  return {
    get: async (fresh) => {
      if (fresh || !current || current.expiresAt - 60_000 < Date.now()) {
        const { access_token: token } = await requestToken(authUrl, linkCode);
        const { exp, iat } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { exp: number; iat: number };
        // Measured with this device's clock, which may be wrong by hours.
        current = { token, expiresAt: Date.now() + (exp - iat) * 1000 };
      }
      return current.token;
    },
  };
}
