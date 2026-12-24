import { createServer, type Server } from 'node:http';
import type { DeviceClaims, DevSigner } from './tokens.js';

export interface LinkedDevice extends DeviceClaims {
  /** Typed once on the device. Phase 2 replaces it with real registration. */
  linkCode: string;
}

/** Stand-in for the phase 2 login: publishes the public key and turns a link code into tokens. */
export function startAuthServer(signer: DevSigner, port: number, options: { host?: string; devices?: () => LinkedDevice[]; endpoints?: { api: string; powersync: string } } = {}): Promise<Server> {
  const server = createServer((request, response) => {
    const send = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (request.method === 'GET' && request.url === '/jwks') return void send(200, { keys: [signer.publicJwk] });
    if (request.method === 'POST' && request.url === '/token') {
      let text = '';
      request.on('data', (chunk) => (text += chunk));
      request.on('end', async () => {
        try {
          const { link_code } = JSON.parse(text) as { link_code: string };
          const device = options.devices?.().find((d) => d.linkCode === link_code);
          if (!device) return send(401, { code: 'UNKNOWN_LINK_CODE' });
          send(200, { access_token: await signer.signDevice(device), device_id: device.deviceId, ...options.endpoints });
        } catch {
          send(400, { code: 'BAD_REQUEST' });
        }
      });
      return;
    }
    send(404, { code: 'NOT_FOUND' });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Docker Desktop reaches the loopback address of the host. Docker on Linux does not.
    server.listen(port, options.host ?? (process.platform === 'linux' ? '0.0.0.0' : '127.0.0.1'), () => resolve(server));
  });
}
