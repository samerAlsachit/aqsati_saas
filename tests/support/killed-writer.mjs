// Saves payments without stopping until the parent kills it. Prints a receipt number only after the commit.
import { createPayment, LocalOperations, openLocalDatabase } from '@aqsati/shop-core';

const { directory, filename, key, deviceId, userId, contractId, cashBoxId } = JSON.parse(process.argv[2]);
const db = await openLocalDatabase({ directory, filename, key });
const ops = new LocalOperations(db, deviceId, { appVersion: 'test' });
for (;;) {
  const { receiptNo } = await createPayment(ops, { userId, sessionId: deviceId }, { contractId, amount: 250n, cashBoxId });
  process.stdout.write(`${receiptNo}\n`);
}
