import { ForbiddenException, Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import {
  envelopeSchema, MalformedOperation, operationSpecs, parseChanges, printedOperations,
  type OperationEnvelope, type OperationResponse, type OperationType, type ParsedChanges, type RejectionCode,
} from '@aqsati/contracts';
import type { DeviceIdentity } from '../auth/device-auth.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { Database, type Tx } from '../db/database.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { canonicalJson, derivedUuid, sha256, withoutCosts } from './canonical.js';
import { Reject, type OpContext, type PendingReview, type Role } from './context.js';
import { permissions } from './permissions.js';

/** After this many failures caused by our own bug the operation leaves the device queue (ADR-0005). */
export const MAX_ATTEMPTS = 5;

type DeviceRow = { branch_id: string; profile: 'shop' | 'collector'; collector_user_id: string | null; status: string };
type Handlers = { [O in OperationType]: (ctx: OpContext, changes: ParsedChanges<O>) => Promise<void> };

@Injectable()
export class SyncService {
  private readonly log = new Logger(SyncService.name);
  private readonly handlers: Handlers;

  constructor(
    private readonly database: Database,
    private readonly reviews: ReviewsService,
    customers: CustomersService,
    inventory: InventoryService,
    contracts: ContractsService,
    payments: PaymentsService,
  ) {
    this.handlers = {
      'customer.create': (ctx, c) => customers.create(ctx, c),
      'customer.update': (ctx, c) => customers.update(ctx, c),
      'product.create': (ctx, c) => inventory.createProduct(ctx, c),
      'purchase.create': (ctx, c) => inventory.purchase(ctx, c.put),
      'contract.create': (ctx, c) => contracts.create(ctx, c.put),
      'contract.cancel': (ctx, c) => contracts.cancel(ctx, c.put),
      'contract.settle_early': (ctx, c) => contracts.settleEarly(ctx, c.put),
      'payment.create': (ctx, c) => payments.record(ctx, c.put.payments[0]!),
      'payment.reverse': (ctx, c) => payments.reverse(ctx, c.put.payments[0]!),
      'review.resolve': (ctx, c) => reviews.resolve(ctx, c),
    };
  }

  /**
   * Applies one operation exactly once. Every business outcome is a normal
   * response, so the queue of the device always goes on. Only a failure on our
   * side throws, and the device then sends the same operation again.
   */
  async receive(identity: DeviceIdentity, body: unknown): Promise<OperationResponse> {
    const operationId = readOperationId(body);
    if (!operationId) throw new UnprocessableEntityException({ code: 'OPERATION_ID_MISSING' });
    const hash = sha256(canonicalJson(body));
    try {
      return await this.database.withTenant(identity.tenantId, (tx) => this.process(tx, identity, operationId, hash, body));
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      if (isTransient(error)) throw new ServiceUnavailableException({ code: 'TRY_AGAIN' });
      this.log.error(`operation ${operationId} failed`, error instanceof Error ? error.stack : String(error));
      return this.afterFailure(identity, operationId, hash, body, error);
    }
  }

  private async process(tx: Tx, identity: DeviceIdentity, operationId: string, hash: string, body: unknown): Promise<OperationResponse> {
    const { now } = (await tx.maybeOne<{ now: Date }>('SELECT clock_timestamp() AS now'))!;
    const device = await this.device(tx, identity);

    const previous = await tx.maybeOne<{ payload_hash: string; response: OperationResponse }>('SELECT payload_hash, response FROM processed_operations WHERE operation_id = $1', [operationId]);
    if (previous?.payload_hash === hash) return { ...previous.response, duplicate: true };

    const base = { tx, tenantId: identity.tenantId, operationId, receivedAt: now, device: { id: identity.deviceId, branchId: device.branch_id, profile: device.profile, collectorUserId: device.collector_user_id } };
    const parsed = envelopeSchema.safeParse(body);
    const envelope = parsed.success ? parsed.data : null;
    if (previous) {
      // The same id with other content. The first operation stays as it is.
      await this.saveRejection(base, derivedUuid(operationId, hash), envelope, body, 'IDEMPOTENCY_MISMATCH', null);
      return { operation_id: operationId, result: 'rejected', code: 'IDEMPOTENCY_MISMATCH', reviews: [], duplicate: false };
    }

    const reviews: PendingReview[] = [];
    if (envelope) {
      const last = await tx.maybeOne<{ seq: bigint | null }>('SELECT max(device_seq) AS seq FROM processed_operations WHERE device_id = $1', [identity.deviceId]);
      const expected = (last?.seq ?? 0n) + 1n;
      if (BigInt(envelope.device_seq) !== expected) {
        reviews.push({ type: 'DEVICE_SEQ_GAP', severity: 'high', entityTable: 'devices', entityId: identity.deviceId, customerId: null, details: { expected, received: envelope.device_seq } });
      }
    }

    const fromHandler: PendingReview[] = [];
    let rejection: Reject | null = null;
    await tx.rows('SAVEPOINT operation');
    try {
      if (device.status !== 'active') throw new Reject('DEVICE_SUSPENDED', 'the device is suspended');
      if (!parsed.success) throw new Reject('MALFORMED', `${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`);
      await this.apply({ ...base, review: (item) => fromHandler.push(item) }, identity, parsed.data);
    } catch (error) {
      rejection = asRejection(error);
      if (!rejection) throw error;
      await tx.rows('ROLLBACK TO SAVEPOINT operation');
    }
    if (rejection) await this.saveRejection(base, operationId, envelope, body, rejection.code, rejection.reason);
    else reviews.push(...fromHandler);
    await this.reviews.open(base, reviews);

    const response: OperationResponse = {
      operation_id: operationId, result: rejection ? 'rejected' : reviews.length ? 'applied_with_review' : 'applied',
      ...(rejection ? { code: rejection.code } : {}), reviews: reviews.map((r) => r.type), duplicate: false,
    };
    await this.remember(tx, identity, operationId, hash, envelope, now, response);
    return response;
  }

  private async apply(base: Pick<OpContext, 'tx' | 'tenantId' | 'operationId' | 'receivedAt' | 'device' | 'review'>, identity: DeviceIdentity, envelope: OperationEnvelope): Promise<void> {
    if (!Object.hasOwn(operationSpecs, envelope.op_type)) throw new Reject('UNKNOWN_OPERATION', envelope.op_type);
    const type = envelope.op_type as OperationType;

    for (const change of envelope.changes) {
      if (!('tenant_id' in change.data)) continue;
      if (change.data.tenant_id !== identity.tenantId) {
        this.log.warn(`security: device ${identity.deviceId} sent a row of another tenant`);
        throw new Reject('CROSS_TENANT', `${change.table} names another tenant`);
      }
      delete change.data.tenant_id;
    }
    for (const { data } of envelope.changes) {
      if (data.actor_user_id !== undefined && data.actor_user_id !== envelope.actor_user_id) throw new Reject('MALFORMED', 'the row and the operation name different users');
      if (data.occurred_at !== undefined && data.occurred_at !== envelope.occurred_at) throw new Reject('MALFORMED', 'the row and the operation have different times');
    }
    const changes = parseChanges(type, envelope.changes);

    const people = await base.tx.rows<{ id: string; role: Role; usable: boolean }>(
      `SELECT u.id, u.role, u.active AND EXISTS (SELECT 1 FROM device_users d WHERE d.user_id = u.id AND d.device_id = $1 AND d.revoked_at IS NULL) AS usable
       FROM users u WHERE u.id = $2 OR u.id = $3`, [identity.deviceId, envelope.actor_user_id, envelope.approved_by_user_id],
    );
    const actor = people.find((p) => p.id === envelope.actor_user_id);
    if (!actor) throw new Reject('ACTOR_UNKNOWN', 'the user does not exist');
    const approver = people.find((p) => p.id === envelope.approved_by_user_id && p.usable && (p.role === 'owner' || p.role === 'manager'));
    const rule = permissions[type];
    if (identity.profile === 'collector' && !rule.onCollectorDevice) throw new Reject('FORBIDDEN', `${type} is not allowed on a collector device`);

    const allowed = actor.usable && rule.roles.includes(actor.role);
    if (!allowed) {
      if (printedOperations.has(type)) {
        base.review({ type: 'ACTOR_NOT_PERMITTED', severity: 'high', entityTable: 'users', entityId: actor.id, customerId: null, details: { op_type: type, role: actor.role, enrolled: actor.usable } });
      } else if (!actor.usable) throw new Reject('ACTOR_NOT_ENROLLED', 'the user may not work on this device');
      else if (!rule.withApproval?.includes(actor.role)) throw new Reject('FORBIDDEN', `${actor.role} may not do ${type}`);
      else if (!approver) throw new Reject('APPROVAL_REQUIRED', `${type} needs a manager`);
    }

    const corrected = new Date(new Date(envelope.occurred_at).getTime() + envelope.clock_offset_ms);
    const ctx: OpContext = {
      ...base, type, actor: { id: actor.id, role: actor.role }, approverId: approver?.id ?? null, occurredAt: envelope.occurred_at,
      effectiveAt: envelope.clock_suspect || corrected > base.receivedAt ? base.receivedAt : corrected,
    };
    await (this.handlers[type] as (ctx: OpContext, changes: unknown) => Promise<void>)(ctx, changes);
  }

  private async device(tx: Tx, identity: DeviceIdentity): Promise<DeviceRow> {
    const device = await tx.maybeOne<DeviceRow>('SELECT branch_id, profile, collector_user_id, status FROM devices WHERE id = $1', [identity.deviceId]);
    if (!device || device.profile !== identity.profile || device.collector_user_id !== identity.collectorUserId) throw new ForbiddenException({ code: 'DEVICE_UNKNOWN' });
    return device;
  }

  /** Keeps the whole operation. Devices see it without costs, and the server keeps the full copy. */
  private async saveRejection(base: Pick<OpContext, 'tx' | 'tenantId' | 'operationId' | 'receivedAt' | 'device'>, id: string, envelope: OperationEnvelope | null, body: unknown, code: RejectionCode, reason: string | null): Promise<void> {
    const raw = body as { op_type?: unknown; changes?: unknown };
    await base.tx.insert('rejected_operations', [{
      tenant_id: base.tenantId, id, operation_id: base.operationId, device_id: base.device.id, actor_user_id: envelope?.actor_user_id ?? null,
      collector_user_id: base.device.collectorUserId, op_type: typeof raw.op_type === 'string' ? raw.op_type.slice(0, 60) : 'unknown', code,
      payload: withoutCosts(body), has_money: Array.isArray(raw.changes) && raw.changes.some((c: { table?: unknown } | null) => c?.table === 'payments'),
      occurred_at: envelope?.occurred_at ?? null, received_at: base.receivedAt,
    }], 'ON CONFLICT (tenant_id, id) DO NOTHING');
    await base.tx.insert('rejected_operation_payloads', [{ tenant_id: base.tenantId, id, payload: body, error: reason }], 'ON CONFLICT (tenant_id, id) DO NOTHING');
  }

  private async remember(tx: Tx, identity: DeviceIdentity, operationId: string, hash: string, envelope: OperationEnvelope | null, now: Date, response: OperationResponse): Promise<void> {
    await tx.insert('processed_operations', [{
      tenant_id: identity.tenantId, operation_id: operationId, device_id: identity.deviceId, device_seq: envelope?.device_seq ?? 0, op_type: envelope?.op_type ?? 'unknown',
      payload_hash: hash, result: response.result, response, occurred_at: envelope?.occurred_at ?? now, received_at: now,
    }]);
  }

  /** Counts in its own transaction, because the failed one was rolled back. */
  private async afterFailure(identity: DeviceIdentity, operationId: string, hash: string, body: unknown, error: unknown): Promise<OperationResponse> {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
    const attempts = await this.database.withTenant(identity.tenantId, async (tx) => {
      const row = await tx.maybeOne<{ attempts: number }>(
        `INSERT INTO operation_attempts AS a (tenant_id, operation_id, attempts, last_error, last_attempt_at) VALUES ($1, $2, 1, $3, now())
         ON CONFLICT (tenant_id, operation_id) DO UPDATE SET attempts = a.attempts + 1, last_error = EXCLUDED.last_error, last_attempt_at = now()
         RETURNING attempts`, [identity.tenantId, operationId, message],
      );
      return row!.attempts;
    });
    if (attempts < MAX_ATTEMPTS) throw new ServiceUnavailableException({ code: 'TRY_AGAIN' });
    return this.database.withTenant(identity.tenantId, async (tx) => {
      const device = await this.device(tx, identity);
      const { now } = (await tx.maybeOne<{ now: Date }>('SELECT clock_timestamp() AS now'))!;
      const envelope = envelopeSchema.safeParse(body).data ?? null;
      const response: OperationResponse = { operation_id: operationId, result: 'rejected', code: 'SERVER_ERROR', reviews: [], duplicate: false };
      await this.saveRejection({ tx, tenantId: identity.tenantId, operationId, receivedAt: now, device: { id: identity.deviceId, branchId: device.branch_id, profile: device.profile, collectorUserId: device.collector_user_id } }, operationId, envelope, body, 'SERVER_ERROR', message);
      await this.remember(tx, identity, operationId, hash, envelope, now, response);
      return response;
    });
  }
}

function readOperationId(body: unknown): string | null {
  const id = (body as { operation_id?: unknown } | null)?.operation_id;
  return envelopeSchema.shape.operation_id.safeParse(id).success ? (id as string) : null;
}

const sqlState = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

function asRejection(error: unknown): Reject | null {
  if (error instanceof Reject) return error;
  if (error instanceof MalformedOperation) return new Reject('MALFORMED', error.message);
  const constraint = (error as { constraint?: string }).constraint ?? '';
  switch (sqlState(error)) {
    case '23503': return new Reject('PARENT_MISSING', constraint);
    case '23505': return new Reject(constraint.endsWith('_pkey') ? 'DUPLICATE_ID' : 'MALFORMED', constraint);
    case '23502': case '23514': return new Reject('MALFORMED', constraint);
    default: return null;
  }
}

/** Trouble with the connection or a lock says nothing about the operation, so it is not counted. */
function isTransient(error: unknown): boolean {
  const code = sqlState(error);
  if (code === undefined) return error instanceof Error && /timeout|Connection terminated|not queryable/i.test(error.message);
  return /^(08|53|57P|40|55P03|E[A-Z]+)/.test(code);
}
