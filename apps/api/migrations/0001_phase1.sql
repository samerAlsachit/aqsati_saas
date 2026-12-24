-- Phase 1: the smallest schema that proves sync, isolation and conflicts.
-- Rules: docs/erd.md, ADR-0007 (ledgers), ADR-0009 (tenant isolation).
-- Runs as app_owner, inside one transaction.

CREATE SEQUENCE server_seq AS bigint;

CREATE FUNCTION current_tenant() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = 'AP001';
END $$;

CREATE DOMAIN currency AS text CHECK (VALUE IN ('IQD', 'USD'));
CREATE DOMAIN money_minor AS bigint CHECK (VALUE BETWEEN -10000000000000 AND 10000000000000);

-- ---------------------------------------------------------------- platform
CREATE TABLE tenants (
  id uuid PRIMARY KEY,
  shop_code text NOT NULL UNIQUE,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended'))
);

-- ---------------------------------------------------------------- identity
CREATE TABLE branches (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE users (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  username text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'cashier', 'collector', 'accountant')),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, username)
);

CREATE TABLE devices (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  code text NOT NULL,
  profile text NOT NULL CHECK (profile IN ('shop', 'collector')),
  collector_user_id uuid,
  can_hold_costs boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, collector_user_id) REFERENCES users (tenant_id, id),
  CHECK ((profile = 'collector') = (collector_user_id IS NOT NULL)),
  CHECK (profile = 'shop' OR NOT can_hold_costs)
);

CREATE TABLE device_users (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  device_id uuid NOT NULL,
  user_id uuid NOT NULL,
  pin_verifier text,
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, device_id, user_id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);

CREATE TABLE cash_boxes (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('drawer', 'safe', 'collector_custody')),
  collector_user_id uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, collector_user_id) REFERENCES users (tenant_id, id),
  CHECK ((kind = 'collector_custody') = (collector_user_id IS NOT NULL))
);

-- --------------------------------------------------------------- customers
CREATE TABLE customers (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  full_name text NOT NULL,
  mother_name text,
  address text,
  landmark text,
  archived boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE customer_phones (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  phone_e164 text NOT NULL,
  label text,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);
CREATE INDEX ON customer_phones (tenant_id, customer_id);

CREATE TABLE collector_assignments (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  collector_user_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, customer_id, collector_user_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, collector_user_id) REFERENCES users (tenant_id, id)
);

-- One row per attempted field change, also when an older change lost (ADR-0015).
CREATE TABLE entity_changes (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  entity_table text NOT NULL,
  entity_id uuid NOT NULL,
  field text NOT NULL,
  old_value text,
  new_value text,
  applied boolean NOT NULL,
  effective_at timestamptz NOT NULL,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX ON entity_changes (tenant_id, entity_id, field, effective_at DESC) WHERE applied;

-- --------------------------------------------------------------- inventory
CREATE TABLE products (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  name text NOT NULL,
  is_serialized boolean NOT NULL DEFAULT false,
  cash_price_minor money_minor NOT NULL CHECK (cash_price_minor >= 0),
  currency currency NOT NULL,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id)
);

-- The serial is not unique on purpose: two offline sales of one IMEI are both kept.
CREATE TABLE product_units (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  product_id uuid NOT NULL,
  serial text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX ON product_units (tenant_id, serial);

CREATE TABLE purchases (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  supplier_name text,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id)
);

CREATE TABLE purchase_lines (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  purchase_id uuid NOT NULL,
  product_id uuid NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_id) REFERENCES purchases (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);

-- Costs live in their own table because most devices never receive them.
CREATE TABLE purchase_line_costs (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  purchase_line_id uuid NOT NULL,
  unit_cost_minor money_minor NOT NULL CHECK (unit_cost_minor >= 0),
  currency currency NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_line_id) REFERENCES purchase_lines (tenant_id, id)
);

CREATE TABLE stock_movements (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid NOT NULL,
  product_unit_id uuid,
  qty_delta integer NOT NULL CHECK (qty_delta <> 0),
  reason text NOT NULL CHECK (reason IN ('purchase', 'sale', 'sale_return', 'transfer_in', 'transfer_out', 'count_adjustment', 'reversal')),
  ref_id uuid NOT NULL,
  reverses_movement_id uuid,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, product_unit_id) REFERENCES product_units (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_movement_id) REFERENCES stock_movements (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id),
  CHECK ((reason = 'reversal') = (reverses_movement_id IS NOT NULL))
);
CREATE INDEX ON stock_movements (tenant_id, branch_id, product_id);
CREATE INDEX ON stock_movements (tenant_id, product_unit_id) WHERE product_unit_id IS NOT NULL;

CREATE TABLE stock_snapshots (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid NOT NULL,
  qty bigint NOT NULL,
  upto_server_seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, product_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);

-- --------------------------------------------------------------- contracts
CREATE TABLE contracts (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  contract_no text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('installment', 'cash')),
  currency currency NOT NULL,
  cash_price_minor money_minor NOT NULL CHECK (cash_price_minor > 0),
  down_payment_minor money_minor NOT NULL CHECK (down_payment_minor >= 0),
  profit_mode text NOT NULL CHECK (profit_mode IN ('amount', 'percent')),
  profit_bps integer CHECK (profit_bps >= 0),
  profit_minor money_minor NOT NULL CHECK (profit_minor >= 0),
  financed_total_minor money_minor NOT NULL CHECK (financed_total_minor >= 0),
  months integer NOT NULL CHECK (months BETWEEN 0 AND 120),
  first_due_on date,
  iqd_per_100_usd bigint CHECK (iqd_per_100_usd > 0),
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id),
  -- Lets children prove that their customer is the contract's customer.
  UNIQUE (tenant_id, id, customer_id),
  CHECK (financed_total_minor = cash_price_minor - down_payment_minor + profit_minor)
);
CREATE INDEX ON contracts (tenant_id, customer_id);

CREATE TABLE contract_lines (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  product_id uuid NOT NULL,
  product_unit_id uuid,
  product_name text NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  unit_price_minor money_minor NOT NULL CHECK (unit_price_minor >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, contract_id, customer_id) REFERENCES contracts (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, product_unit_id) REFERENCES product_units (tenant_id, id)
);
CREATE INDEX ON contract_lines (tenant_id, contract_id);

CREATE TABLE installments (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq >= 0),
  kind text NOT NULL CHECK (kind IN ('down_payment', 'regular')),
  due_on date NOT NULL,
  amount_minor money_minor NOT NULL CHECK (amount_minor > 0),
  currency currency NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, contract_id, seq),
  UNIQUE (tenant_id, id, contract_id, customer_id),
  FOREIGN KEY (tenant_id, contract_id, customer_id) REFERENCES contracts (tenant_id, id, customer_id),
  CHECK ((seq = 0) = (kind = 'down_payment'))
);

CREATE TABLE contract_events (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('cancelled', 'returned', 'rescheduled', 'early_settled')),
  reason text NOT NULL,
  seen_payment_ids jsonb NOT NULL,
  approved_by_user_id uuid,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, contract_id, customer_id) REFERENCES contracts (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, approved_by_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX ON contract_events (tenant_id, contract_id);

CREATE TABLE contract_adjustments (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  event_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('early_discount', 'cancel', 'return', 'reschedule_out')),
  amount_minor money_minor NOT NULL CHECK (amount_minor > 0),
  currency currency NOT NULL,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id, contract_id, customer_id),
  FOREIGN KEY (tenant_id, contract_id, customer_id) REFERENCES contracts (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES contract_events (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX ON contract_adjustments (tenant_id, contract_id);

CREATE TABLE adjustment_allocations (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  adjustment_id uuid NOT NULL,
  installment_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  amount_minor money_minor NOT NULL CHECK (amount_minor <> 0),
  currency currency NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, adjustment_id, contract_id, customer_id) REFERENCES contract_adjustments (tenant_id, id, contract_id, customer_id),
  FOREIGN KEY (tenant_id, installment_id, contract_id, customer_id) REFERENCES installments (tenant_id, id, contract_id, customer_id)
);
CREATE INDEX ON adjustment_allocations (tenant_id, contract_id);

-- ---------------------------------------------------------------- payments
-- The receipt number is not unique on purpose: a printed receipt is never refused.
CREATE TABLE payments (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  cash_box_id uuid NOT NULL,
  collector_user_id uuid,
  receipt_no text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('payment', 'reversal')),
  method text NOT NULL CHECK (method = 'cash'),
  amount_minor money_minor NOT NULL,
  currency currency NOT NULL,
  applied_minor money_minor NOT NULL,
  applied_currency currency NOT NULL,
  provisional_split jsonb NOT NULL,
  reverses_payment_id uuid,
  reason text,
  approved_by_user_id uuid,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id, contract_id, customer_id),
  FOREIGN KEY (tenant_id, contract_id, customer_id) REFERENCES contracts (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_box_id) REFERENCES cash_boxes (tenant_id, id),
  FOREIGN KEY (tenant_id, collector_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_payment_id, contract_id, customer_id) REFERENCES payments (tenant_id, id, contract_id, customer_id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id),
  CHECK ((kind = 'reversal') = (reverses_payment_id IS NOT NULL)),
  CHECK (kind <> 'reversal' OR reason IS NOT NULL),
  CHECK ((kind = 'payment' AND amount_minor > 0 AND applied_minor > 0) OR (kind = 'reversal' AND amount_minor < 0 AND applied_minor < 0)),
  -- Cross-currency payments wait for the owner's answer to M5 and M7.
  CHECK (currency = applied_currency AND amount_minor = applied_minor)
);
CREATE INDEX ON payments (tenant_id, contract_id);
CREATE INDEX ON payments (tenant_id, receipt_no);
CREATE INDEX ON payments (tenant_id, cash_box_id);
CREATE INDEX ON payments (tenant_id, reverses_payment_id) WHERE reverses_payment_id IS NOT NULL;

CREATE TABLE payment_allocations (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  payment_id uuid NOT NULL,
  installment_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  amount_minor money_minor NOT NULL CHECK (amount_minor <> 0),
  currency currency NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id, contract_id, customer_id) REFERENCES payments (tenant_id, id, contract_id, customer_id),
  FOREIGN KEY (tenant_id, installment_id, contract_id, customer_id) REFERENCES installments (tenant_id, id, contract_id, customer_id)
);
CREATE INDEX ON payment_allocations (tenant_id, contract_id);
CREATE INDEX ON payment_allocations (tenant_id, payment_id);

CREATE TABLE customer_credit_entries (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  amount_minor money_minor NOT NULL CHECK (amount_minor <> 0),
  currency currency NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payments (tenant_id, id)
);
CREATE INDEX ON customer_credit_entries (tenant_id, customer_id);
CREATE INDEX ON customer_credit_entries (tenant_id, payment_id);

CREATE TABLE installment_balances (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL, -- same value as installment_id
  installment_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  allocated_minor money_minor NOT NULL,
  adjusted_minor money_minor NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, installment_id, contract_id, customer_id) REFERENCES installments (tenant_id, id, contract_id, customer_id),
  CHECK (id = installment_id),
  CHECK (allocated_minor >= 0 AND adjusted_minor >= 0)
);
CREATE INDEX ON installment_balances (tenant_id, contract_id);

CREATE TABLE contract_balances (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL, -- same value as contract_id
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  allocated_minor money_minor NOT NULL,
  adjusted_minor money_minor NOT NULL,
  outstanding_minor money_minor NOT NULL CHECK (outstanding_minor >= 0),
  base_status text NOT NULL CHECK (base_status IN ('active', 'completed', 'cancelled', 'rescheduled')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, contract_id, customer_id) REFERENCES contracts (tenant_id, id, customer_id),
  CHECK (id = contract_id)
);

-- ------------------------------------------------------- operation intake
CREATE TABLE processed_operations (
  tenant_id uuid NOT NULL REFERENCES tenants,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  device_seq bigint NOT NULL,
  op_type text NOT NULL,
  payload_hash text NOT NULL,
  result text NOT NULL CHECK (result IN ('applied', 'applied_with_review', 'rejected')),
  response jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, operation_id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
);
CREATE INDEX ON processed_operations (tenant_id, device_id, device_seq DESC);

CREATE TABLE operation_attempts (
  tenant_id uuid NOT NULL REFERENCES tenants,
  operation_id uuid NOT NULL,
  attempts integer NOT NULL,
  last_error text NOT NULL,
  last_attempt_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, operation_id)
);

CREATE TABLE rejected_operations (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  -- Not a foreign key: an unknown user is one of the reasons to reject.
  actor_user_id uuid,
  collector_user_id uuid,
  op_type text NOT NULL,
  code text NOT NULL,
  payload jsonb NOT NULL,
  has_money boolean NOT NULL,
  occurred_at timestamptz,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, collector_user_id) REFERENCES users (tenant_id, id)
);

-- Server only: the full copy, which may contain costs.
CREATE TABLE rejected_operation_payloads (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  payload jsonb NOT NULL,
  error text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, id) REFERENCES rejected_operations (tenant_id, id)
);

CREATE TABLE review_items (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  collector_user_id uuid,
  type text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('normal', 'high')),
  entity_table text NOT NULL,
  entity_id uuid NOT NULL,
  customer_id uuid,
  details jsonb NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, collector_user_id) REFERENCES users (tenant_id, id)
);

CREATE TABLE review_resolutions (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL,
  review_item_id uuid,
  rejected_operation_id uuid,
  decision text NOT NULL CHECK (decision IN ('acknowledged')),
  note text,
  collector_user_id uuid,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  server_seq bigint NOT NULL DEFAULT nextval('server_seq'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, review_item_id) REFERENCES review_items (tenant_id, id),
  FOREIGN KEY (tenant_id, rejected_operation_id) REFERENCES rejected_operations (tenant_id, id),
  FOREIGN KEY (tenant_id, collector_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id),
  CHECK ((review_item_id IS NULL) <> (rejected_operation_id IS NULL))
);

-- ------------------------------------------------------- derived balances
-- One definition of every contract balance, used live and by the rebuild.
CREATE FUNCTION refresh_contract_balances(p_contract uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO installment_balances AS b (tenant_id, id, installment_id, contract_id, customer_id, allocated_minor, adjusted_minor)
  SELECT i.tenant_id, i.id, i.id, i.contract_id, i.customer_id, COALESCE(p.total, 0), COALESCE(a.total, 0)
  FROM installments i
  LEFT JOIN (SELECT installment_id, sum(amount_minor) AS total FROM payment_allocations
             WHERE tenant_id = current_tenant() AND contract_id = p_contract GROUP BY 1) p ON p.installment_id = i.id
  LEFT JOIN (SELECT installment_id, sum(amount_minor) AS total FROM adjustment_allocations
             WHERE tenant_id = current_tenant() AND contract_id = p_contract GROUP BY 1) a ON a.installment_id = i.id
  WHERE i.tenant_id = current_tenant() AND i.contract_id = p_contract
  ON CONFLICT (tenant_id, id) DO UPDATE
    SET allocated_minor = EXCLUDED.allocated_minor, adjusted_minor = EXCLUDED.adjusted_minor
    WHERE (b.allocated_minor, b.adjusted_minor) IS DISTINCT FROM (EXCLUDED.allocated_minor, EXCLUDED.adjusted_minor);

  INSERT INTO contract_balances AS b (tenant_id, id, contract_id, customer_id, allocated_minor, adjusted_minor, outstanding_minor, base_status)
  SELECT c.tenant_id, c.id, c.id, c.customer_id, t.allocated, t.adjusted, t.amount - t.allocated - t.adjusted,
    CASE
      WHEN closed.type IN ('cancelled', 'returned') THEN 'cancelled'
      WHEN closed.type = 'rescheduled' THEN 'rescheduled'
      WHEN t.amount = t.allocated + t.adjusted THEN 'completed'
      ELSE 'active'
    END
  FROM contracts c
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(i.amount_minor), 0) AS amount, COALESCE(sum(ib.allocated_minor), 0) AS allocated, COALESCE(sum(ib.adjusted_minor), 0) AS adjusted
    FROM installments i JOIN installment_balances ib ON ib.tenant_id = i.tenant_id AND ib.id = i.id
    WHERE i.tenant_id = c.tenant_id AND i.contract_id = c.id
  ) t
  LEFT JOIN LATERAL (
    SELECT e.type FROM contract_events e
    WHERE e.tenant_id = c.tenant_id AND e.contract_id = c.id AND e.type IN ('cancelled', 'returned', 'rescheduled')
    ORDER BY e.server_seq LIMIT 1
  ) closed ON true
  WHERE c.tenant_id = current_tenant() AND c.id = p_contract
  ON CONFLICT (tenant_id, id) DO UPDATE
    SET allocated_minor = EXCLUDED.allocated_minor, adjusted_minor = EXCLUDED.adjusted_minor,
        outstanding_minor = EXCLUDED.outstanding_minor, base_status = EXCLUDED.base_status
    WHERE (b.allocated_minor, b.adjusted_minor, b.outstanding_minor, b.base_status)
      IS DISTINCT FROM (EXCLUDED.allocated_minor, EXCLUDED.adjusted_minor, EXCLUDED.outstanding_minor, EXCLUDED.base_status);
$$;

CREATE FUNCTION refresh_stock_snapshot(p_branch uuid, p_product uuid) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO stock_snapshots AS s (tenant_id, id, branch_id, product_id, qty, upto_server_seq)
  SELECT current_tenant(), md5(p_branch::text || p_product::text)::uuid, p_branch, p_product, sum(qty_delta), max(server_seq)
  FROM stock_movements
  WHERE tenant_id = current_tenant() AND branch_id = p_branch AND product_id = p_product
  HAVING count(*) > 0
  ON CONFLICT (tenant_id, branch_id, product_id) DO UPDATE SET qty = EXCLUDED.qty, upto_server_seq = EXCLUDED.upto_server_seq
  RETURNING qty;
$$;

-- Deletes every summary of the current tenant and derives it again from the ledgers.
CREATE FUNCTION rebuild_summaries() RETURNS void LANGUAGE sql AS $$
  DELETE FROM contract_balances WHERE tenant_id = current_tenant();
  DELETE FROM installment_balances WHERE tenant_id = current_tenant();
  DELETE FROM stock_snapshots WHERE tenant_id = current_tenant();
  SELECT refresh_contract_balances(id) FROM contracts WHERE tenant_id = current_tenant();
  SELECT refresh_stock_snapshot(branch_id, product_id)
    FROM (SELECT DISTINCT branch_id, product_id FROM stock_movements WHERE tenant_id = current_tenant()) m;
$$;

-- security_invoker: without it the view would read with the owner's rights.
CREATE VIEW cash_box_totals WITH (security_invoker = true) AS
  SELECT tenant_id, cash_box_id, currency, sum(amount_minor)::bigint AS balance_minor
  FROM payments WHERE method = 'cash' GROUP BY 1, 2, 3;

-- ------------------------------------------------------------- protection
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
           WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY[
    'entity_changes', 'purchases', 'purchase_lines', 'purchase_line_costs', 'stock_movements',
    'contracts', 'contract_lines', 'installments', 'contract_events', 'contract_adjustments', 'adjustment_allocations',
    'payments', 'payment_allocations', 'customer_credit_entries',
    'rejected_operations', 'rejected_operation_payloads', 'review_items', 'review_resolutions', 'processed_operations']
  LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t);
  END LOOP;
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_api, powersync_repl;
GRANT USAGE ON SEQUENCE server_seq TO app_api;

GRANT SELECT ON branches, users, devices, device_users, cash_boxes, collector_assignments, cash_box_totals TO app_api;
GRANT SELECT, INSERT ON
  entity_changes, product_units, purchases, purchase_lines, purchase_line_costs, stock_movements,
  contracts, contract_lines, installments, contract_events, contract_adjustments, adjustment_allocations,
  payments, payment_allocations, customer_credit_entries,
  processed_operations, rejected_operations, rejected_operation_payloads, review_items, review_resolutions TO app_api;
GRANT SELECT, INSERT, UPDATE ON customers, customer_phones, products, operation_attempts TO app_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON installment_balances, contract_balances, stock_snapshots TO app_api;

-- ---------------------------------------------------------------- sync
CREATE PUBLICATION powersync FOR TABLE
  branches, devices, users, device_users, cash_boxes,
  customers, customer_phones, collector_assignments, entity_changes,
  products, product_units, purchases, purchase_lines, purchase_line_costs, stock_movements, stock_snapshots,
  contracts, contract_lines, installments, contract_events, contract_adjustments, adjustment_allocations,
  payments, payment_allocations, customer_credit_entries, installment_balances, contract_balances,
  rejected_operations, review_items, review_resolutions;

DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_publication_tables WHERE pubname = 'powersync'
  LOOP EXECUTE format('GRANT SELECT ON %I TO powersync_repl', t); END LOOP;
END $$;
