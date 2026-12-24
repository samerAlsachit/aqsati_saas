# مخطط القاعدة (ERD)

هذا تصميم منطقي. الـ migrations تُكتب مع كل مرحلة، ولا تُنشأ جداول قبل وقتها.

## قواعد عامة

- كل `id` من نوع `uuid` (UUIDv7) يولده العميل، أو السيرفر لما يكتبه السيرفر.
- كل جدول محل فيه `tenant_id` و `UNIQUE (tenant_id, id)`، والمفاتيح الأجنبية مركبة. لم تُكرر في الرسوم للاختصار.
- المبالغ `bigint` بلاحقة `_minor`، ومعها `currency`.
- التواريخ التجارية `date`، والأوقات `timestamptz` بـ UTC.
- جداول الحركات تحمل كلها **أعمدة الحركة**: `operation_id`، `device_id`، `actor_user_id`، `occurred_at`، `received_at`، `server_seq`.
- كل جدول تابع لزبون يحمل `customer_id` ثابتاً (ADR-0010).

## 1. المنصة والهوية

```mermaid
erDiagram
  plans ||--o{ subscriptions : has
  tenants ||--o{ subscriptions : has
  subscriptions ||--o{ subscription_payments : has
  tenants ||--o{ branches : has
  tenants ||--o{ users : has
  tenants ||--o{ devices : has
  branches ||--o{ devices : has
  devices ||--o{ device_users : enrolls
  users ||--o{ device_users : enrolled
  devices ||--o{ licences : issued
  tenants ||--o{ support_access_grants : approves
  tenants {
    uuid id PK
    text shop_code "unique, for login"
    text name
    text status "active, suspended"
  }
  plans {
    uuid id PK
    text name
    int max_devices
    int max_branches
    int max_users
  }
  subscriptions {
    uuid id PK
    uuid tenant_id FK
    uuid plan_id FK
    date starts_on
    date ends_on
    text status
  }
  subscription_payments {
    uuid id PK
    uuid subscription_id FK
    bigint amount_minor
    text currency
    text method "manual"
  }
  branches {
    uuid id PK
    text code "B1"
    text name
  }
  users {
    uuid id PK
    text username
    text display_name
    text role "owner, manager, cashier, collector, accountant"
    bool active
  }
  devices {
    uuid id PK
    uuid branch_id FK
    text code "D3, never reused"
    text profile "shop, collector"
    uuid collector_user_id FK "collector only"
    bool can_hold_costs
    text status "active, suspended"
    timestamptz last_sync_at
  }
  device_users {
    uuid id PK
    uuid device_id FK
    uuid user_id FK
    text pin_verifier "argon2id"
    timestamptz revoked_at
  }
  licences {
    uuid id PK
    uuid device_id FK
    timestamptz issued_at
    timestamptz valid_until
  }
  support_access_grants {
    uuid id PK
    uuid admin_id FK
    uuid approved_by FK
    timestamptz expires_at
    text reason
  }
```

جداول أخرى: `platform_admins` (مع TOTP)، `user_credentials` (كلمات المرور، لا تُنشر للمزامنة)، `audit_log` (append-only).

## 2. الزبائن

```mermaid
erDiagram
  customers ||--o{ customer_phones : has
  customers ||--o{ guarantors : has
  customers ||--o{ customer_files : has
  customers ||--o{ customer_notes : has
  customers ||--o{ promises_to_pay : makes
  customers ||--o{ collector_assignments : assigned
  users ||--o{ collector_assignments : collects
  customers {
    uuid id PK
    text full_name
    text mother_name
    text address
    text landmark "nearest known point"
    uuid merged_into_id FK
    bool archived
  }
  customer_phones {
    uuid id PK
    uuid customer_id FK
    text phone_e164
    text label
    bool active
  }
  guarantors {
    uuid id PK
    uuid customer_id FK
    text full_name
    text phone_e164
    text address
  }
  customer_files {
    uuid id PK
    uuid customer_id FK
    text kind
    text object_key
    text sha256
    text upload_state
  }
  customer_notes {
    uuid id PK
    uuid customer_id FK
    text body
  }
  promises_to_pay {
    uuid id PK
    uuid customer_id FK
    uuid contract_id FK
    date promised_on
    bigint amount_minor
    text currency
  }
  collector_assignments {
    uuid id PK
    uuid customer_id FK
    uuid collector_user_id FK
    bool active
  }
```

`entity_changes` (append-only) يحفظ تاريخ كل حقل حسب ADR-0015.

## 3. المخزن

```mermaid
erDiagram
  products ||--o{ product_barcodes : has
  products ||--o{ product_units : tracks
  products ||--o{ stock_movements : moves
  product_units ||--o{ stock_movements : moves
  branches ||--o{ stock_movements : at
  purchases ||--o{ purchase_lines : has
  products ||--o{ purchase_lines : in
  purchase_lines ||--|| purchase_line_costs : costs
  products ||--o{ stock_snapshots : summarized
  products {
    uuid id PK
    text name
    bool is_serialized
    bigint cash_price_minor
    text currency
    bool active
  }
  product_barcodes {
    uuid id PK
    uuid product_id FK
    text barcode "indexed, not unique"
  }
  product_units {
    uuid id PK
    uuid product_id FK
    text serial "IMEI, indexed, not unique"
  }
  purchases {
    uuid id PK
    uuid branch_id FK
    text supplier_name
  }
  purchase_lines {
    uuid id PK
    uuid purchase_id FK
    uuid product_id FK
    int qty
  }
  purchase_line_costs {
    uuid id PK
    uuid purchase_line_id FK
    bigint unit_cost_minor
    text currency
  }
  stock_movements {
    uuid id PK
    uuid branch_id FK
    uuid product_id FK
    uuid product_unit_id FK "serialized only"
    int qty_delta
    text reason "purchase, sale, sale_return, transfer_in, transfer_out, count_adjustment, reversal"
    uuid ref_id
    uuid reverses_movement_id FK
    bigint server_seq
  }
  stock_snapshots {
    uuid id PK
    uuid branch_id FK
    uuid product_id FK
    int qty
    bigint upto_server_seq
  }
```

- **لا قيد فريد على الـ IMEI ولا قيد `qty >= 0`.** سياسة التعارض تقبل البيعين، والقيد كان سيرفض الثاني. السيرفر يكتشف الحالة ويفتح بند مراجعة.
- الكلفة في جدول منفصل لأنها لا تصل إلا للأجهزة المسموح لها.
- `stock_counts` و `stock_count_lines` للجرد، وينتجان حركات `count_adjustment`.

## 4. العقود والدفعات

```mermaid
erDiagram
  customers ||--o{ contracts : signs
  contracts ||--o{ contract_lines : has
  contract_lines ||--o| contract_line_costs : costs
  contracts ||--o{ installments : has
  contracts ||--o{ contract_events : has
  contracts ||--o{ contract_adjustments : has
  contract_adjustments ||--o{ adjustment_allocations : splits
  installments ||--o{ adjustment_allocations : reduced
  contracts ||--o{ payments : receives
  customers ||--o{ payments : pays
  payments ||--o{ payment_allocations : splits
  installments ||--o{ payment_allocations : filled
  payments ||--o{ customer_credit_entries : credits
  payments ||--o| payments : reverses
  installments ||--|| installment_balances : summarized
  contracts ||--|| contract_balances : summarized
  contracts {
    uuid id PK
    uuid customer_id FK
    uuid branch_id FK
    text contract_no "B1-D3-C000042"
    text kind "installment, cash"
    text currency
    bigint cash_price_minor
    bigint down_payment_minor
    text profit_mode "amount, percent"
    int profit_bps
    bigint profit_minor
    bigint financed_total_minor
    int months
    date first_due_on
    bigint iqd_per_100_usd "locked"
    uuid rescheduled_from_id FK
  }
  contract_lines {
    uuid id PK
    uuid contract_id FK
    uuid customer_id FK
    uuid product_id FK
    uuid product_unit_id FK
    text product_name "snapshot"
    int qty
    bigint unit_price_minor
  }
  contract_line_costs {
    uuid id PK
    uuid contract_line_id FK
    bigint cost_minor
    text currency
  }
  installments {
    uuid id PK
    uuid contract_id FK
    uuid customer_id FK
    int seq "0 = down payment"
    text kind "down_payment, regular"
    date due_on
    bigint amount_minor
    text currency
  }
  contract_events {
    uuid id PK
    uuid contract_id FK
    uuid customer_id FK
    text type "cancelled, returned, rescheduled, early_settled"
    text reason
    jsonb seen_payment_ids "what the device saw"
    uuid approved_by_user_id FK
  }
  contract_adjustments {
    uuid id PK
    uuid event_id FK
    uuid contract_id FK
    uuid customer_id FK
    text kind "early_discount, cancel, return, reschedule_out"
    bigint amount_minor
    text currency
  }
  payments {
    uuid id PK
    uuid customer_id FK
    uuid contract_id FK
    uuid branch_id FK
    uuid cash_box_id FK
    uuid shift_id FK
    uuid collector_user_id FK
    text receipt_no "B1-D3-000125, indexed, not unique"
    text kind "payment, reversal, refund"
    text method "cash, customer_credit"
    bigint amount_minor "signed, tendered"
    text currency
    bigint iqd_per_100_usd "locked if cross-currency"
    bigint applied_minor "contract currency"
    text applied_currency
    jsonb provisional_split "what the device showed"
    uuid reverses_payment_id FK
    text reason
    timestamptz occurred_at
    timestamptz received_at "null = not processed yet"
    bigint server_seq
  }
  payment_allocations {
    uuid id PK
    uuid payment_id FK
    uuid installment_id FK
    uuid contract_id FK
    uuid customer_id FK
    bigint amount_minor "signed"
    text currency
  }
  adjustment_allocations {
    uuid id PK
    uuid adjustment_id FK
    uuid installment_id FK
    uuid contract_id FK
    uuid customer_id FK
    bigint amount_minor
    text currency
  }
  customer_credit_entries {
    uuid id PK
    uuid customer_id FK
    uuid payment_id FK
    bigint amount_minor "signed"
    text currency
  }
  installment_balances {
    uuid id PK
    uuid installment_id FK
    uuid customer_id FK
    bigint allocated_minor
    bigint adjusted_minor
  }
  contract_balances {
    uuid id PK
    uuid contract_id FK
    uuid customer_id FK
    bigint allocated_minor
    bigint adjusted_minor
    bigint outstanding_minor
    text base_status "active, completed, cancelled, rescheduled"
  }
```

### حالة العقد
الحالات `active` و `completed` و `cancelled` و `rescheduled` تُشتق من الأحداث والأرصدة، ويحفظها السيرفر في `base_status`.

**`overdue` لا تُخزن.** تُحسب عند العرض: عقد `active` وفيه قسط له سعة باقية (بعد المدفوع والخصم) وتاريخه قبل اليوم في بغداد. لو خزّناها لصارت خاطئة على جهاز مقطوع يومين.

الإرجاع يعطي حالة `cancelled` مع حدث `returned`، لأن المواصفات تحدد خمس حالات فقط.

## 5. الصندوق

```mermaid
erDiagram
  branches ||--o{ cash_boxes : has
  cash_boxes ||--o{ shifts : opens
  shifts ||--o| shift_closings : closes
  shift_closings ||--o{ shift_closing_counts : counts
  cash_boxes ||--o{ cash_movements : has
  cash_boxes ||--o{ cash_transfers : from_to
  cash_boxes ||--o{ cash_box_balances : summarized
  shifts ||--o{ payments : during
  cash_boxes {
    uuid id PK
    uuid branch_id FK
    text kind "drawer, safe, collector_custody"
    uuid collector_user_id FK
  }
  shifts {
    uuid id PK
    uuid cash_box_id FK
    uuid opened_by FK
    timestamptz opened_at
  }
  shift_closings {
    uuid id PK
    uuid shift_id FK
    timestamptz closed_at
  }
  shift_closing_counts {
    uuid id PK
    uuid shift_closing_id FK
    text currency
    bigint expected_minor "snapshot"
    bigint counted_minor
    bigint difference_minor
  }
  cash_movements {
    uuid id PK
    uuid cash_box_id FK
    uuid shift_id FK
    text kind "expense, deposit, withdrawal, count_difference, reversal"
    bigint amount_minor "signed"
    text currency
    text note
    uuid reverses_movement_id FK
    uuid collector_user_id FK "custody box only"
  }
  cash_box_balances {
    uuid id PK
    uuid cash_box_id FK
    uuid collector_user_id FK "custody box only"
    text currency
    bigint balance_minor
    bigint upto_server_seq
  }
  cash_transfers {
    uuid id PK
    uuid from_box_id FK
    uuid to_box_id FK
    bigint amount_minor
    text currency
    text kind "collector_handover, safe_drop"
    uuid received_by FK
    uuid collector_user_id FK "handover only"
  }
```

- الوردية تخص جهازاً واحداً وصندوقاً واحداً. الفتح والإغلاق صفان منفصلان، فلا `UPDATE`.
- إذا وصلت دفعة لوردية مغلقة، لا تتغير لقطة الإغلاق. يُفتح بند مراجعة بالفرق.
- تسليم العهدة يسجله **المستلم** على جهاز المحل، وهو من يعدّ النقد. يطبع وصلاً للمحصّل.

## 6. المزامنة والمراجعة

```mermaid
erDiagram
  devices ||--o{ processed_operations : sends
  devices ||--o{ rejected_operations : sends
  processed_operations ||--o{ review_items : raises
  processed_operations {
    uuid operation_id PK
    uuid tenant_id PK
    uuid device_id FK
    bigint device_seq
    text payload_hash
    text result
    timestamptz occurred_at
    timestamptz received_at
  }
  rejected_operations {
    uuid id PK
    uuid operation_id
    uuid device_id FK
    uuid actor_user_id FK
    uuid collector_user_id FK
    text op_type
    text code
    jsonb payload "cost fields removed"
    bool has_money
    timestamptz occurred_at
    timestamptz received_at
  }
  review_items {
    uuid id PK
    uuid operation_id FK
    uuid collector_user_id FK
    text type
    text severity
    uuid entity_id
    jsonb details
  }
  review_resolutions {
    uuid id PK
    uuid review_item_id FK "one of the two"
    uuid rejected_operation_id FK "one of the two"
    text decision
    text note
    uuid resolved_by FK
    uuid collector_user_id FK
  }
  review_items ||--o| review_resolutions : resolved
  rejected_operations ||--o| review_resolutions : resolved
```

`rejected_operation_payloads` (سيرفر فقط) يحفظ النسخة الكاملة للعملية المرفوضة، وفيها الكلفة إن وجدت.

`operation_attempts` (سيرفر فقط) يعدّ محاولات العملية الفاشلة بخطأ برمجي.

لا نحذف البند بعد حله، بل نضيف صفاً في `review_resolutions`.

## 7. التذكيرات

`notification_templates` و `notification_outbox` (مع `dedupe_key` فريد) و `notification_attempts`. تفاصيلها في المرحلة 6.

## 8. من يكتب ماذا

كل جدول له كاتب واحد معروف. **C** = العميل عبر عملية، **S** = السيرفر فقط، **A** = الأدمن.

| الجدول | إدخال | تعديل | حذف | المزامنة |
|---|:-:|:-:|:-:|---|
| `tenants`, `plans`, `subscriptions` | A | A | — | لا |
| `subscription_payments`, `support_access_grants` | A / S | — | — | لا |
| `branches`, `users`, `devices`, `device_users`, `cash_boxes` | S (أونلاين فقط) | S | — | نعم، أعمدة محددة |
| `user_credentials`, `licences`, `audit_log` | S | S (عدا السجل) | — | لا |
| `customers`, `customer_phones`, `guarantors` | C | C لكل حقل | أرشفة فقط | نعم |
| `customer_notes`, `promises_to_pay` | C | — | — | نعم |
| `customer_files` | C | S (`upload_state`) | — | نعم |
| `collector_assignments` | S (أونلاين فقط) | S | — | نعم |
| `products`, `product_barcodes`, `product_units` | C | C لكل حقل | أرشفة فقط | نعم، `shop` |
| `purchases`, `purchase_lines`, `stock_counts`, `stock_count_lines` | C | — | — | نعم، `shop` |
| `purchase_line_costs` | C | — | — | نعم، بالكلفة فقط |
| `contract_line_costs` | S | — | — | نعم، بالكلفة فقط |
| **`stock_movements`** | C | — | — | نعم، `shop` |
| **`contracts`, `contract_lines`, `installments`** | C | — | — | نعم |
| **`contract_events`, `contract_adjustments`** | C | — | — | نعم |
| **`payments`** | C | — | — | نعم |
| **`payment_allocations`, `adjustment_allocations`, `customer_credit_entries`** | **S** | — | — | نعم |
| `shifts`, `shift_closings`, `shift_closing_counts` | C | — | — | نعم، `shop` |
| **`cash_movements`, `cash_transfers`** | C | — | — | نعم |
| الملخصات (`*_balances`, `*_snapshots`) | S | S | S (إعادة بناء) | نعم |
| **`exchange_rates`** (معلق على M7) | C | — | — | نعم |
| `rejected_operation_payloads` | S | — | — | لا |
| `processed_operations`, `operation_attempts` | S | S | — | لا |
| `rejected_operations`, `review_items` | S | — | — | نعم |
| `review_resolutions` | C | — | — | نعم |
| `entity_changes` | S | — | — | نعم، `shop` |

**العريض** = append-only مفروض بالصلاحيات و trigger. السيرفر يضع `received_at` و `server_seq` لحظة الإدخال.

`contracts` لا يُعدّل أيضاً: كل تغيير حدث أو عقد جديد.

**التحقق المزدوج:** العميل يكتب `installments` لأن العقد يُطبع وهو أوف لاين. السيرفر يعيد حساب الجدول بنفس الدالة، وأي اختلاف يفتح بند مراجعة `SCHEDULE_MISMATCH`. ونفس الشيء لمطابقة `stock_movements` مع `contract_lines`، و `applied_minor` مع سعر الصرف.

## 9. جداول محلية فقط (لا تُزامَن)

| الجدول | الغرض |
|---|---|
| `local_state` | عداد الوصولات والعقود و `device_seq`، وفرق الساعة |
| `local_sessions` | الجلسة الحالية ومحاولات PIN |
| `local_licence` | الترخيص و `max_seen_time` |
| `local_cart` | السلة المفتوحة، حتى لا تضيع عند الإغلاق المفاجئ |
| `file_uploads` | طابور الصور |
| `customer_search` | فهرس البحث |

`client_operations` جدول insert-only: يُرفع ولا يُحفظ محلياً بعد الرفع.
