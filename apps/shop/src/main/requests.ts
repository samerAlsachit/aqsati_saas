import { z } from 'zod';
import type { RequestName, Requests } from '../shared/api.js';

const id = z.uuid();
const text = z.string().max(500);
const phones = z.array(z.string().max(40)).max(20);
const fields = { fullName: text, motherName: text, address: text, landmark: text };
const nothing = z.undefined();

/** The main process trusts nothing that comes from the window (ADR-0017). */
export const requestSchemas: { [N in RequestName]: z.ZodType<Requests[N]['input']> } = {
  'app.state': nothing,
  'app.locale': z.strictObject({ locale: z.enum(['ar', 'ckb']) }),
  'device.link': z.strictObject({ server: z.url({ protocol: /^https?$/ }), code: z.string().trim().min(1).max(100) }),
  'session.start': z.strictObject({ userId: id }),
  'session.end': nothing,
  'customers.search': z.strictObject({ text: z.string().max(200) }),
  'customers.get': z.strictObject({ id }),
  'customers.create': z.strictObject({ ...fields, phones }),
  'customers.update': z.strictObject({ id, changes: z.strictObject(fields).partial() as z.ZodType<Requests['customers.update']['input']['changes']>, addPhones: phones, removePhoneIds: z.array(id).max(20) }),
  'payments.recent': nothing,
  'payments.create': z.strictObject({ contractId: id, amount: z.string().max(40) }),
  'payments.reverse': z.strictObject({ paymentId: id, reason: text }),
  'attention.list': nothing,
  'attention.resolve': z.strictObject({ subject: z.enum(['review', 'rejected']), id, note: text }),
};
