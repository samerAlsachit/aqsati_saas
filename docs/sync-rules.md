# قواعد المزامنة

## 1. التنزيل: ما الذي يصل لكل جهاز

| النطاق | يصله | لا يصله |
|---|---|---|
| `shop` | كل زبائن المحل وعقوده ودفعاته ومخزنه وصناديقه من كل الفروع | الكلفة، وأي محل آخر |
| `shop` مع `can_hold_costs` | ما سبق + جداول الكلفة | أي محل آخر |
| `collector` | زبائنه المخصصون وما يتبعهم، ودفعاته وعهدته ومراجعاته | باقي الزبائن، المخزن، الكلفة، الورديات |

كلمات المرور والتراخيص وسجل التدقيق ليست في الـ publication أصلاً، فلا يمكن أن تُزامَن بالخطأ.

### مسودة Sync Streams

هذا توضيح للتصميم. الملف الفعلي يُكتب في المرحلة 1.

```yaml
config:
  edition: 3
  storage_version: 2
  timestamp_max_precision: milliseconds

streams:
  shop_data:
    auto_subscribe: true
    queries:
      - SELECT id, tenant_id, code, name FROM branches WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT id, tenant_id, display_name, role, active FROM users WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM cash_boxes WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM customers WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM customer_phones WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM guarantors WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM products WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM stock_movements WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM contracts WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM installments WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM payments WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM payment_allocations WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM contract_balances WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM rejected_operations WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM review_items WHERE tenant_id = auth.parameter('shop_tenant_id')

  shop_costs:
    auto_subscribe: true
    queries:
      - SELECT * FROM purchase_line_costs WHERE tenant_id = auth.parameter('cost_tenant_id')
      - SELECT * FROM contract_line_costs WHERE tenant_id = auth.parameter('cost_tenant_id')

  device_pins:
    auto_subscribe: true
    query: SELECT * FROM device_users WHERE device_id = auth.user_id() AND tenant_id = auth.parameter('shop_tenant_id')

  collector_customers:
    auto_subscribe: true
    with:
      mine: SELECT customer_id FROM collector_assignments WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id') AND active = true
    queries:
      - SELECT * FROM customers WHERE id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM customer_phones WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM guarantors WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM contracts WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM installments WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM payments WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM payment_allocations WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM contract_balances WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')

  collector_own:
    auto_subscribe: true
    queries:
      - SELECT * FROM payments WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM rejected_operations WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM review_items WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
```

الجداول الباقية من مصفوفة [erd.md](erd.md#8-من-يكتب-ماذا) تتبع نفس النمطين.

### قواعد ثابتة للـ streams
1. كل استعلام مقيد بـ claim موقّع. claim غير موجود يعني صفر صفوف.
2. لا `subscription.parameter` ولا `connection.parameter` في أي شرط حماية.
3. نفس الأولوية لكل البيانات المالية. الأولويات المختلفة تسمح بظهور عقد بدون دفعاته لحظياً.
4. جدول `payments` يظهر في streamين للمحصّل. الأعمدة متطابقة فيهما، لأن PowerSync يحتفظ بنسخة واحدة لكل `id`.
5. `users` بأعمدة محددة دائماً، وليس `SELECT *`.

### حساب الحدود
| الجهاز | buckets | نتائج وسيطة |
|---|---|---|
| `shop` | 2، أو 3 مع الكلفة، مهما كبر المحل | 0 |
| `collector` بـ 800 زبون | 801 | 800 |

الحد الافتراضي 1000 لكل منهما، ونرفعه إلى 2000 (ADR-0010).

**مصدر الأرقام:** المسودة أعلاه تُرجمت بمحرك PowerSync الرسمي (`@powersync/service-sync-rules` 0.45.6) بدون أخطاء، ثم حوكيت بمحلين وتوكنات مختلفة. في نفس المحاكاة: توكن بدون claims لم يستلم أي صف، وparameters مزورة من العميل لم تؤثر، وتخصيص مزروع من محل آخر لم يسرّب شيئاً. هذه محاكاة للمحرك فقط، والاختبار على خدمة حقيقية مع PostgreSQL في المرحلة 1.

## 2. الرفع

### على الجهاز
1. `LocalOperations.run` ينفذ معاملة SQLite واحدة فيها كل الصفوف مع الغلاف.
2. `uploadData` يأخذ **معاملة كاملة** واحدة في كل مرة، ويرسلها إلى `POST /v1/sync/operations`.
3. عند 2xx يستدعي `complete()` مهما كانت النتيجة التجارية. عند خطأ شبكة أو 5xx يرمي خطأ فتُعاد المحاولة. عند 401 يجدد التوكن.

### على السيرفر، في معاملة واحدة
1. من التوكن: `tenant_id` و `device_id` ونوع الجهاز. نضبط سياق RLS.
2. قفل المحل.
3. فحص `processed_operations`: مكررة؟ نرجع النتيجة المحفوظة.
4. التحقق من المخطط، والمستخدم، وتسجيله على الجهاز، وصلاحيته.
5. أي `tenant_id` داخل البيانات يجب أن يطابق التوكن، وإلا رفض `CROSS_TENANT` مع تسجيل أمني.
6. فحص `device_seq`: فجوة أو تكرار يفتح بند مراجعة ولا يوقف العملية.
7. تنفيذ معالج نوع العملية: الإدخال، التوزيع، الملخصات، بنود المراجعة.
8. تسجيل النتيجة ثم commit.

لا يُقبل أي تعديل عام على جدول. كل `op_type` له معالج يعرف أي جداول وأعمدة مسموحة، وما عداها مرفوض.

### أنواع العمليات
`customer.create`، `customer.update`، `customer.add_file`، `customer.add_note`، `promise.create`، `product.upsert`، `purchase.create`، `stock.transfer`، `stock.count`، `contract.create`، `contract.cancel`، `contract.return`، `contract.reschedule`، `contract.settle_early`، `payment.create`، `payment.reverse`، `shift.open`، `shift.close`، `cash.movement`، `cash.transfer`، `review.resolve`.

`device.register` و `collector.assign` وإدارة المستخدمين **أونلاين فقط**، وليست من هذا المسار.

## 3. سياسة التعارض

| الحالة | كيف يكتشفها السيرفر | ما يُطبق | بند المراجعة |
|---|---|---|---|
| محصّلان استلما نفس القسط | أول قسط في التوزيع الفعلي ليس `intended_installment_id` | الدفعتان محفوظتان، والزائد للقسط التالي ثم رصيد دائن | `ALLOCATION_DIFFERS`، ويُنبَّه المدير |
| بيع آخر قطعة من جهازين | الكمية بعد الحركة أقل من صفر | البيعان مقبولان، والكمية سالبة | `NEGATIVE_STOCK` |
| نفس الـ IMEI بيع مرتين | للقطعة حركة بيع سابقة غير معكوسة | العقدان محفوظان وفعالان، ودفعاتهما تعمل | `DUPLICATE_SERIAL_SALE` على الثاني، أولوية عالية |
| تعديل زبون من جهازين | مقارنة `effective_at` لكل حقل | الأحدث لكل حقل (ADR-0015) | لا يوجد، والقيمة القديمة في `entity_changes` |
| دفعة على عقد أُلغي | حالة العقد `cancelled` | الدفعة محفوظة وتدخل الصندوق، بدون توزيع | `PAYMENT_ON_CANCELLED`، أولوية عالية |

«الثاني» يعني الثاني **وصولاً** للسيرفر. قد يكون الأول بيعاً في الواقع، ولذلك يعرض البند `occurred_at` للاثنين والقرار للمدير.

### حالات إضافية وجدتها أثناء التصميم

| الحالة | السلوك |
|---|---|
| عكس نفس الدفعة من جهازين | الثاني محفوظ بلا أثر على التوزيع، ومراجعة `DOUBLE_REVERSAL` |
| رقم وصل مكرر (قاعدة منسوخة مثلاً) | الدفعتان محفوظتان، ومراجعة `DUPLICATE_RECEIPT_NO` |
| إلغاء عقد وهناك دفعة لم تصل بعد | عند وصولها تصير `PAYMENT_ON_CANCELLED` |
| إلغاء نفس العقد من جهازين | الثاني يُسجل بلا أثر، ومراجعة |
| دفعة من محصّل بعد نقل الزبون عنه | تُقبل وتُوزَّع، ومراجعة `COLLECTOR_NOT_ASSIGNED` |
| دفعة لوردية مغلقة | محفوظة، ومراجعة `LATE_SHIFT_ENTRY` بالفرق |
| دفعة على عقد مرفوض | `rejected_operations` برمز `PARENT_MISSING` و `has_money = true` |
| عمليات من جهاز موقوف | محجوزة لموافقة المالك |
| عمليات بعد انتهاء الترخيص | تُستقبل بشكل عادي |
| مستخدم أُوقف وله عمليات قديمة | المالية تُقبل مع مراجعة، وغير المالية تُرفض إذا كان `effective_at` بعد الإيقاف |

## 4. حدود يجب معرفتها

- **الرفع يسبق التنزيل.** ما دام في الطابور عمليات، لا يستلم الجهاز بيانات جديدة. لذلك رفع العمليات سريع وصغير، والصور في طابور منفصل.
- **المزامنة الأولى** لمحل كبير تحتاج وقتاً، وتقفل الكتابة المحلية لثوانٍ عند تطبيقها. نعرض شاشة تقدم، ولا نسمح بالبيع قبل اكتمالها أول مرة.
- **نشر streams جديد** يعيد تنزيل كل شيء لكل الأجهزة (ADR-0003).
- **الجهاز لا يرى حركات الأجهزة الأخرى وهو مقطوع.** كشف IMEI المكرر ونقص المخزون محلياً تنبيه مبكر فقط، والحكم النهائي للسيرفر.
