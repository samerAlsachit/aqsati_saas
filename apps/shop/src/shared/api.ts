import type { AttentionRow, CustomerDetail, CustomerRow, Employee, PaymentRow } from '@aqsati/shop-core';

export type { AttentionRow, CustomerRow, Employee, PaymentRow };

export interface SyncStatus {
  online: boolean;
  lastSyncedAt: string | null;
  pending: number;
  oldestPending: string | null;
  attention: number;
  /** The last upload failed although there is a connection. */
  uploadFailing: boolean;
}

export type Locale = 'ar' | 'ckb';

export type AppState = { locale: Locale } & (
  | { phase: 'unlinked'; defaultServer: string }
  | { phase: 'blocked'; code: string }
  | { phase: 'first-sync'; online: boolean; error: string | null }
  | { phase: 'choose-employee' | 'ready'; shop: { branch: string; branchCode: string; deviceCode: string; suspended: boolean }; employees: Employee[]; employee: Employee | null; status: SyncStatus }
);

export interface InstallmentView {
  seq: number;
  dueOn: string;
  /** Amounts cross to the screen as text, so no number type can round them. */
  amount: string;
  paid: string;
  discounted: string;
}

export interface ContractView {
  id: string;
  contractNo: string;
  currency: 'IQD' | 'USD';
  status: 'active' | 'completed' | 'cancelled' | 'rescheduled';
  outstanding: string;
  installments: InstallmentView[];
}

export interface CustomerView extends Omit<CustomerDetail, 'contracts'> {
  contracts: ContractView[];
  payments: PaymentRow[];
}

export interface CustomerFields {
  fullName: string;
  motherName: string;
  address: string;
  landmark: string;
}

/** Everything the screens can ask for. There is no other way out of them. */
export interface Requests {
  'app.state': { input: undefined; output: AppState };
  'app.locale': { input: { locale: Locale }; output: void };
  'device.link': { input: { server: string; code: string }; output: void };
  'session.start': { input: { userId: string }; output: void };
  'session.end': { input: undefined; output: void };
  'customers.search': { input: { text: string }; output: CustomerRow[] };
  'customers.get': { input: { id: string }; output: CustomerView | null };
  'customers.create': { input: CustomerFields & { phones: string[] }; output: { id: string } };
  'customers.update': { input: { id: string; changes: Partial<CustomerFields>; addPhones: string[]; removePhoneIds: string[] }; output: void };
  'payments.recent': { input: undefined; output: PaymentRow[] };
  'payments.create': { input: { contractId: string; amount: string }; output: { paymentId: string; receiptNo: string } };
  'payments.reverse': { input: { paymentId: string; reason: string }; output: { paymentId: string; receiptNo: string } };
  'attention.list': { input: undefined; output: AttentionRow[] };
  'attention.resolve': { input: { subject: 'review' | 'rejected'; id: string; note: string }; output: void };
}

export type RequestName = keyof Requests;
export type Answer<N extends RequestName> = { ok: true; value: Requests[N]['output'] } | { ok: false; code: string };

export const requestNames = [
  'app.state', 'app.locale', 'device.link', 'session.start', 'session.end', 'customers.search', 'customers.get', 'customers.create', 'customers.update',
  'payments.recent', 'payments.create', 'payments.reverse', 'attention.list', 'attention.resolve',
] as const satisfies readonly RequestName[];

type Call<N extends RequestName> = Requests[N]['input'] extends undefined ? () => Promise<Answer<N>> : (input: Requests[N]['input']) => Promise<Answer<N>>;

export interface Bridge {
  appState: Call<'app.state'>;
  setLocale: Call<'app.locale'>;
  linkDevice: Call<'device.link'>;
  startSession: Call<'session.start'>;
  endSession: Call<'session.end'>;
  searchCustomers: Call<'customers.search'>;
  getCustomer: Call<'customers.get'>;
  createCustomer: Call<'customers.create'>;
  updateCustomer: Call<'customers.update'>;
  recentPayments: Call<'payments.recent'>;
  createPayment: Call<'payments.create'>;
  reversePayment: Call<'payments.reverse'>;
  listAttention: Call<'attention.list'>;
  resolveAttention: Call<'attention.resolve'>;
  /** Called after local data or the sync state changed. Returns a function that stops it. */
  onChange(listener: (kind: 'data' | 'state') => void): () => void;
}
