import { contextBridge, ipcRenderer } from 'electron';
import type { Bridge, RequestName } from '../shared/api.js';

const call = (name: RequestName) => (input?: unknown) => ipcRenderer.invoke(name, input);

const bridge = {
  appState: call('app.state'),
  setLocale: call('app.locale'),
  linkDevice: call('device.link'),
  startSession: call('session.start'),
  endSession: call('session.end'),
  searchCustomers: call('customers.search'),
  getCustomer: call('customers.get'),
  createCustomer: call('customers.create'),
  updateCustomer: call('customers.update'),
  recentPayments: call('payments.recent'),
  createPayment: call('payments.create'),
  reversePayment: call('payments.reverse'),
  listAttention: call('attention.list'),
  resolveAttention: call('attention.resolve'),
  onChange: (listener) => {
    const handler = (_event: unknown, kind: 'data' | 'state') => listener(kind);
    ipcRenderer.on('changed', handler);
    return () => ipcRenderer.removeListener('changed', handler);
  },
} as Bridge;

contextBridge.exposeInMainWorld('aqsati', bridge);
