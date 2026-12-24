import { MoneyError, outstanding, parseTypedAmount } from '@aqsati/money-core';
import {
  attention, connect, createCustomer, createPayment, customerDetail, customerPayments, employees, loadContract, LocalOperationError, LocalOperations, openLocalDatabase,
  queueState, recentPayments, resolveReview, reversePayment, searchCustomers, updateCustomer, watchChanges, type Actor, type Employee, type LocalDatabase,
} from '@aqsati/shop-core';
import { uuidv7 } from 'uuidv7';
import type { AppState, ContractView, RequestName, Requests, SyncStatus } from '../shared/api.js';
import { DeviceStore, DeviceStoreError, type LinkedDevice } from './device-store.js';
import type { Settings } from './settings.js';
import { LinkError, requestToken, tokenSource } from './tokens.js';

type Handlers = { [N in RequestName]: (input: Requests[N]['input']) => Promise<Requests[N]['output']> };

/** The program without its window. Only this class touches the database and the network. */
export class Shop {
  private db: LocalDatabase | null = null;
  private ops: LocalOperations | null = null;
  private device: LinkedDevice | null = null;
  private blocked: string | null = null;
  private session: { employee: Employee; sessionId: string } | null = null;
  private uploadFailing = false;

  constructor(
    private readonly store: DeviceStore,
    private readonly options: { appVersion: string; defaultServer: string; workerUrl: URL; settings: Settings; changed: (kind: 'data' | 'state') => void },
  ) {}

  /** Opens the local data. It never waits for the internet. */
  async start(): Promise<void> {
    try {
      const device = await this.store.load();
      if (device) await this.open(device);
    } catch (error) {
      console.error('the local data could not be opened', error);
      this.blocked = error instanceof DeviceStoreError ? error.code : 'DATABASE_UNREADABLE';
    }
  }

  private async open(device: LinkedDevice): Promise<void> {
    this.db = await openLocalDatabase({ directory: this.store.dataDirectory, filename: 'shop.db', key: device.databaseKey, workerUrl: this.options.workerUrl });
    this.ops = new LocalOperations(this.db, device.deviceId, { appVersion: this.options.appVersion });
    this.device = device;
    watchChanges(this.db, () => this.options.changed('data'));
    this.db.registerListener({ statusChanged: () => this.options.changed('state') });
    // Not awaited: it keeps trying in the background for as long as the program runs.
    void connect(this.ops, {
      apiUrl: device.apiUrl,
      powersyncUrl: device.powersyncUrl,
      tokens: tokenSource(device.authUrl, device.linkCode),
      fetch: async (...request) => {
        try {
          const response = await fetch(...request);
          this.uploadFailing = !response.ok && response.status !== 401;
          return response;
        } finally {
          this.options.changed('state');
        }
      },
    }).catch((error: unknown) => console.error('sync could not start', error));
  }

  async close(): Promise<void> {
    await this.db?.close();
    this.db = null;
  }

  pendingCount(): Promise<number> {
    return this.ops ? this.ops.pendingCount() : Promise.resolve(0);
  }

  private get data(): { db: LocalDatabase; ops: LocalOperations; device: LinkedDevice } {
    if (!this.db || !this.ops || !this.device) throw new LocalOperationError('NOT_LINKED');
    return { db: this.db, ops: this.ops, device: this.device };
  }

  /** Checked again for every write, because the owner may have removed the employee meanwhile. */
  private async actor(roles?: Employee['role'][]): Promise<Actor> {
    if (!this.session) throw new LocalOperationError('NO_EMPLOYEE');
    const { db, device } = this.data;
    const employee = (await employees(db, device.deviceId)).find((e) => e.id === this.session!.employee.id);
    if (!employee) {
      this.session = null;
      this.options.changed('state');
      throw new LocalOperationError('NO_EMPLOYEE');
    }
    if (roles && !roles.includes(employee.role)) throw new LocalOperationError('MANAGER_ONLY');
    return { userId: employee.id, sessionId: this.session.sessionId };
  }

  private async cashBox(): Promise<string> {
    const { db, device } = this.data;
    const box = await db.getOptional<{ id: string }>(
      `SELECT c.id FROM cash_boxes c JOIN devices d ON d.branch_id = c.branch_id WHERE d.id = ? AND c.kind = 'drawer' ORDER BY c.id LIMIT 1`, [device.deviceId]);
    if (!box) throw new LocalOperationError('NO_CASH_BOX');
    return box.id;
  }

  private async contractView({ id, contract_no: contractNo }: { id: string; contract_no: string }): Promise<ContractView> {
    const contract = (await loadContract(this.data.db, id))!;
    return {
      id, contractNo, currency: contract.currency, status: contract.status, outstanding: outstanding(contract.installments).toString(),
      installments: contract.installments.map((i) => ({ seq: i.seq, dueOn: i.dueOn, amount: i.amount.toString(), paid: i.allocated.toString(), discounted: i.adjusted.toString() })),
    };
  }

  private async state(): Promise<AppState> {
    const locale = this.options.settings.locale;
    if (this.blocked) return { locale, phase: 'blocked', code: this.blocked };
    if (!this.db || !this.device) return { locale, phase: 'unlinked', defaultServer: this.options.defaultServer };
    const { currentStatus: sync } = this.db;
    const device = await this.db.getOptional<{ code: string; status: string; branch: string; branch_code: string }>(
      'SELECT d.code, d.status, b.name AS branch, b.code AS branch_code FROM devices d JOIN branches b ON b.id = d.branch_id WHERE d.id = ?', [this.device.deviceId]);
    if (!device) return { locale, phase: 'first-sync', online: sync.connected, error: sync.downloadError ? 'SERVER_UNREACHABLE' : null };
    const staff = await employees(this.db, this.device.deviceId);
    const employee = staff.find((e) => e.id === this.session?.employee.id) ?? null;
    const queue = await queueState(this.db);
    const status: SyncStatus = {
      online: sync.connected, lastSyncedAt: sync.lastSyncedAt?.toISOString() ?? null, pending: queue.pending, oldestPending: queue.oldest, attention: queue.attention,
      uploadFailing: queue.pending > 0 && sync.connected && this.uploadFailing,
    };
    return {
      locale, phase: employee ? 'ready' : 'choose-employee', employees: staff, employee, status,
      shop: { branch: device.branch, branchCode: device.branch_code, deviceCode: device.code, suspended: device.status !== 'active' },
    };
  }

  readonly handlers: Handlers = {
    'app.state': () => this.state(),
    'app.locale': async ({ locale }) => {
      this.options.settings.locale = locale;
      this.options.changed('state');
    },
    'device.link': async ({ server, code }) => {
      if (this.device || this.blocked) throw new LocalOperationError('ALREADY_LINKED');
      const answer = await requestToken(server, code);
      await this.open(await this.store.save({ deviceId: answer.device_id, authUrl: server, apiUrl: answer.api, powersyncUrl: answer.powersync, linkCode: code }));
      this.options.changed('state');
    },
    'session.start': async ({ userId }) => {
      const { db, device } = this.data;
      const employee = (await employees(db, device.deviceId)).find((e) => e.id === userId);
      if (!employee) throw new LocalOperationError('NO_EMPLOYEE');
      this.session = { employee, sessionId: uuidv7() };
      this.options.changed('state');
    },
    'session.end': async () => {
      this.session = null;
      this.options.changed('state');
    },
    'customers.search': ({ text }) => searchCustomers(this.data.db, text),
    'customers.get': async ({ id }) => {
      const { db } = this.data;
      const customer = await customerDetail(db, id);
      if (!customer) return null;
      const contracts: ContractView[] = [];
      for (const contract of customer.contracts) contracts.push(await this.contractView(contract));
      return { ...customer, contracts, payments: await customerPayments(db, id) };
    },
    'customers.create': async (input) => ({ id: await createCustomer(this.data.ops, await this.actor(['owner', 'manager', 'cashier']), input) }),
    'customers.update': async ({ id, changes, addPhones, removePhoneIds }) =>
      updateCustomer(this.data.ops, await this.actor(['owner', 'manager', 'cashier']), id, { ...changes, addPhones, removePhoneIds }),
    'payments.recent': () => recentPayments(this.data.db),
    'payments.create': async ({ contractId, amount }) => {
      const contract = await loadContract(this.data.db, contractId);
      if (!contract) throw new LocalOperationError('CONTRACT_NOT_FOUND');
      const parsed = parseTypedAmount(amount, contract.currency);
      if (parsed === null) throw new LocalOperationError('AMOUNT_INVALID');
      return createPayment(this.data.ops, await this.actor(['owner', 'manager', 'cashier']), { contractId, amount: parsed, cashBoxId: await this.cashBox() });
    },
    // A cashier will need a manager's PIN, which comes with the login of phase 2.
    'payments.reverse': async ({ paymentId, reason }) =>
      reversePayment(this.data.ops, await this.actor(['owner', 'manager']), { paymentId, reason, cashBoxId: await this.cashBox() }),
    'attention.list': () => attention(this.data.db),
    'attention.resolve': async (input) => resolveReview(this.data.ops, await this.actor(['owner', 'manager']), input),
  };
}

/** What the screen may know about a failure. Anything unexpected stays in the log. */
export function errorCode(error: unknown): string {
  if (error instanceof LocalOperationError || error instanceof LinkError || error instanceof DeviceStoreError || error instanceof MoneyError) return error.code;
  console.error(error);
  return 'UNEXPECTED';
}

