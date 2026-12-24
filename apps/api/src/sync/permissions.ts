import type { OperationType } from '@aqsati/contracts';
import type { Role } from './context.js';

const manager: Role[] = ['owner', 'manager'];
const sales: Role[] = ['owner', 'manager', 'cashier'];

/** architecture.md section 5. `withApproval` roles need a manager's PIN on the same device. */
export const permissions: Record<OperationType, { roles: Role[]; withApproval?: Role[]; onCollectorDevice?: boolean }> = {
  'customer.create': { roles: sales },
  'customer.update': { roles: sales },
  'product.create': { roles: manager, withApproval: ['cashier'] },
  'purchase.create': { roles: manager, withApproval: ['cashier'] },
  'contract.create': { roles: sales },
  'contract.cancel': { roles: manager, withApproval: ['cashier'] },
  'contract.settle_early': { roles: manager, withApproval: ['cashier'] },
  'payment.create': { roles: [...sales, 'collector'], onCollectorDevice: true },
  'payment.reverse': { roles: manager, withApproval: ['cashier'] },
  'review.resolve': { roles: manager },
};
