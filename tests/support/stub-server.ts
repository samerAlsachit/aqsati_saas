import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { uuidv7 } from 'uuidv7';

/**
 * Speaks just enough of the server for the window tests, which run on Windows
 * runners without Docker. What the real server does is proven in tests/sync.
 */
type Row = Record<string, string | number | null>;
interface Entry { op_id: string; op: 'PUT' | 'REMOVE'; object_type: string; object_id: string; checksum: number; subkey: string; data: string | null }
export interface Received { operation_id: string; op_type: string; device_seq: number; app_version: string; changes: { table: string; op: string; id: string; data: Row }[] }

const LINK_CODE = 'TEST-LINK-CODE';
const BUCKET = 'shop';

export class StubServer {
  readonly linkCode = LINK_CODE;
  readonly received: Received[] = [];
  readonly ids = { tenant: uuidv7(), branch: uuidv7(), device: uuidv7(), box: uuidv7(), owner: uuidv7(), manager: uuidv7(), cashier: uuidv7(), customer: uuidv7(), contract: uuidv7() };
  private readonly entries: Entry[] = [];
  private readonly streams = new Set<{ response: ServerResponse; sent: number }>();
  private server: Server | null = null;
  private port = 0;
  private checkpointRequest = 0;

  constructor() {
    const { tenant, branch, device, box, customer, contract } = this.ids;
    this.add('branches', branch, { code: 'B1', name: 'الفرع الرئيسي' });
    this.add('devices', device, { branch_id: branch, code: 'D1', profile: 'shop', status: 'active' });
    this.add('cash_boxes', box, { branch_id: branch, kind: 'drawer', collector_user_id: null });
    for (const [role, name] of [['owner', 'أبو علي'], ['manager', 'حيدر جبار'], ['cashier', 'زينب ناصر']] as const) {
      this.add('users', this.ids[role], { display_name: name, role, active: 1 });
      this.add('device_users', uuidv7(), { device_id: device, user_id: this.ids[role], pin_verifier: null, revoked_at: null });
    }
    this.add('customers', customer, { full_name: 'أحمد علي', mother_name: null, address: 'بغداد', landmark: null, archived: 0 });
    this.add('customer_phones', uuidv7(), { customer_id: customer, phone_e164: '+9647701234567', label: null, active: 1 });
    this.add('contracts', contract, { customer_id: customer, branch_id: branch, contract_no: 'B1-D1-C000001', kind: 'installment', currency: 'IQD', received_at: '2026-12-01T00:00:00Z' });
    this.add('contract_balances', contract, { contract_id: contract, customer_id: customer, allocated_minor: 0, adjusted_minor: 0, outstanding_minor: 999_000, base_status: 'active' });
    for (let seq = 1; seq <= 12; seq++) {
      this.add('installments', uuidv7(), { contract_id: contract, customer_id: customer, seq, kind: 'regular', due_on: `2027-${String(seq).padStart(2, '0')}-15`, amount_minor: 83_250, currency: 'IQD' });
    }
    void tenant;
  }

  add(table: string, id: string, data: Row): void {
    const op = this.entries.length + 1;
    this.entries.push({ op_id: String(op), op: 'PUT', object_type: table, object_id: id, checksum: op, subkey: id, data: JSON.stringify({ id, tenant_id: this.ids.tenant, ...data }) });
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    this.server = createServer((request, response) => void this.answer(request, response));
    await new Promise<void>((resolve) => this.server!.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as { port: number }).port;
  }

  /** The internet is gone: open connections break and new ones are refused. */
  async stop(): Promise<void> {
    const closed = new Promise((resolve) => this.server!.close(resolve));
    this.server!.closeAllConnections();
    this.streams.clear();
    await closed;
  }

  /** Sends what is new to every connected program. */
  publish(): void {
    for (const stream of this.streams) this.push(stream);
  }

  private push(stream: { response: ServerResponse; sent: number }): void {
    const last = String(this.entries.length);
    const checksum = this.entries.reduce((sum, e) => (sum + e.checksum) | 0, 0);
    const line = (value: unknown) => stream.response.write(`${JSON.stringify(value)}\n`);
    line({ checkpoint: {
      last_op_id: last, buckets: [{ bucket: BUCKET, checksum, count: this.entries.length, priority: 3, subscriptions: [{ default: 0 }] }], streams: [{ name: BUCKET, is_default: true, errors: [] }],
      ...(this.checkpointRequest ? { write_checkpoint: String(this.checkpointRequest) } : {}),
    } });
    if (stream.sent < this.entries.length) line({ data: { bucket: BUCKET, after: String(stream.sent), has_more: false, data: this.entries.slice(stream.sent), next_after: last } });
    line({ checkpoint_complete: { last_op_id: last } });
    stream.sent = this.entries.length;
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let text = '';
    for await (const chunk of request) text += chunk;
    const json = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const route = request.url!.split('?')[0];
    if (route === '/token') {
      if ((JSON.parse(text) as { link_code: string }).link_code !== LINK_CODE) return void json(401, {});
      const now = Math.floor(Date.now() / 1000);
      const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
      return void json(200, { access_token: `${part({ alg: 'none' })}.${part({ sub: this.ids.device, iat: now, exp: now + 900 })}.x`, device_id: this.ids.device, api: this.url, powersync: this.url });
    }
    if (route === '/sync/stream') {
      const body = JSON.parse(text) as { buckets?: { name: string; after: string }[] };
      response.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const stream = { response, sent: Number(body.buckets?.find((b) => b.name === BUCKET)?.after ?? 0) };
      this.streams.add(stream);
      response.on('close', () => this.streams.delete(stream));
      return this.push(stream);
    }
    if (route === '/sync/checkpoint-request' || route === '/write-checkpoint2.json') {
      this.checkpointRequest = Math.max(this.checkpointRequest + 1, Number((text ? (JSON.parse(text) as { checkpoint_request_id?: string }) : {}).checkpoint_request_id ?? 0));
      json(200, { data: { checkpoint_request_id: String(this.checkpointRequest), write_checkpoint: String(this.checkpointRequest) } });
      return this.publish();
    }
    if (route === '/v1/sync/operations') {
      const operation = JSON.parse(text) as Received;
      if (!this.received.some((r) => r.operation_id === operation.operation_id)) {
        this.received.push(operation);
        for (const c of operation.changes) this.add(c.table, c.id, { ...c.data, ...(c.table === 'payments' ? { received_at: new Date().toISOString(), server_seq: this.received.length } : {}) });
      }
      return void json(200, { operation_id: operation.operation_id, result: 'applied', reviews: [], duplicate: false, server_time: new Date().toISOString() });
    }
    json(404, {});
  }
}
