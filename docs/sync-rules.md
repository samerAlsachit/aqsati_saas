# قواعد المزامنة

## 1. التنزيل: ما الذي يصل لكل جهاز

| النطاق | يصله | لا يصله |
|---|---|---|
| `shop` | كل زبائن المحل وعقوده ودفعاته ومخزنه وصناديقه من كل الفروع | الكلفة، وأي محل آخر |
| `shop` مع `can_hold_costs` | ما سبق + جداول الكلفة | أي محل آخر |
| `collector` | زبائنه المخصصون وما يتبعهم، ودفعاته وعهدته ومراجعاته، وصف الـ PIN لجهازه، وأسماء الفروع | باقي الزبائن، المخزن، الكلفة، الورديات |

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
      - SELECT id, tenant_id, branch_id, code, profile, status FROM devices WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT id, tenant_id, display_name, role, active FROM users WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM cash_boxes WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM customers WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM customer_phones WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM guarantors WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM customer_files WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM customer_notes WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM promises_to_pay WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM collector_assignments WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM entity_changes WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM products WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM product_barcodes WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM product_units WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM purchases WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM purchase_lines WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM stock_counts WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM stock_count_lines WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM stock_movements WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM stock_snapshots WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM exchange_rates WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM contracts WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM contract_lines WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM installments WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM contract_events WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM contract_adjustments WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM adjustment_allocations WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM payments WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM payment_allocations WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM customer_credit_entries WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM installment_balances WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM contract_balances WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM shifts WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM shift_closings WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM shift_closing_counts WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM cash_movements WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM cash_transfers WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM cash_box_balances WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM rejected_operations WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM review_items WHERE tenant_id = auth.parameter('shop_tenant_id')
      - SELECT * FROM review_resolutions WHERE tenant_id = auth.parameter('shop_tenant_id')

  shop_costs:
    auto_subscribe: true
    queries:
      - SELECT * FROM purchase_line_costs WHERE tenant_id = auth.parameter('cost_tenant_id')
      - SELECT * FROM contract_line_costs WHERE tenant_id = auth.parameter('cost_tenant_id')

  shop_pins:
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
      - SELECT * FROM customer_files WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM customer_notes WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM promises_to_pay WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM contracts WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM contract_lines WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM installments WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM contract_events WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM contract_adjustments WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM adjustment_allocations WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM payments WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM payment_allocations WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM customer_credit_entries WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM installment_balances WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM contract_balances WHERE customer_id IN mine AND tenant_id = auth.parameter('collector_tenant_id')

  collector_own:
    auto_subscribe: true
    queries:
      - SELECT * FROM cash_boxes WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM payments WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM cash_movements WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM cash_transfers WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM cash_box_balances WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM rejected_operations WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM review_items WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM review_resolutions WHERE collector_user_id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')

  collector_device:
    auto_subscribe: true
    queries:
      - SELECT * FROM device_users WHERE device_id = auth.user_id() AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT id, tenant_id, branch_id, code, profile, status FROM devices WHERE id = auth.user_id() AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT id, tenant_id, code, name FROM branches WHERE tenant_id = auth.parameter('collector_tenant_id')
      - SELECT id, tenant_id, display_name, role, active FROM users WHERE id = auth.parameter('collector_user_id') AND tenant_id = auth.parameter('collector_tenant_id')
      - SELECT * FROM exchange_rates WHERE tenant_id = auth.parameter('collector_tenant_id')
```

المسودة تغطي كل الجداول المتزامنة في مصفوفة [erd.md](erd.md#8-من-يكتب-ماذا).

### قواعد ثابتة للـ streams
1. كل استعلام مقيد بـ claim موقّع. claim غير موجود يعني صفر صفوف.
2. لا `subscription.parameter` ولا `connection.parameter` في أي شرط حماية.
3. نفس الأولوية لكل البيانات المالية. الأولويات المختلفة تسمح بظهور عقد بدون دفعاته لحظياً.
4. جدول `payments` يظهر في streamين للمحصّل. الأعمدة متطابقة فيهما، لأن PowerSync يحتفظ بنسخة واحدة لكل `id`.
5. `users` و `devices` بأعمدة محددة دائماً، وليس `SELECT *`.
6. الجدول الذي يحتاجه المحصّل يجب أن يحمل `customer_id` أو `collector_user_id` على الصف نفسه، لأن PowerSync لا يقسم البيانات بعمود غير موجود.
7. الكلفة لا تصل بطريق غير مباشر: `rejected_operations.payload` و `review_items.details` تُنظَّف من حقول الكلفة. النسخة الكاملة في `rejected_operation_payloads`، وهي سيرفر فقط.

### حساب الحدود
| الجهاز | buckets | نتائج وسيطة |
|---|---|---|
| `shop` | 2، أو 3 مع الكلفة، مهما كبر المحل | 0 |
| `collector` بـ 800 زبون | 804 | 800 |

الحد الافتراضي 1000 لكل منهما، ونرفعه إلى 2000 (ADR-0010).

**مصدر الأرقام:** المسودة أعلاه تُرجمت بمحرك PowerSync الرسمي (`@powersync/service-sync-rules` 0.45.6) بدون أخطاء، ثم حوكيت بكل الجداول، بمحلين وفي كل محل محصّلان لكل منهما 800 زبون. في نفس المحاكاة: توكن بدون claims لم يستلم أي صف، وparameters مزورة من العميل لم تؤثر، وتخصيص مزروع من محل آخر لم يسرّب شيئاً، ولم يستلم محصّل أي صف من محصّل آخر. هذه محاكاة للمحرك فقط، والاختبار على خدمة حقيقية مع PostgreSQL في المرحلة 1.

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
| محصّلان استلما نفس القسط | التوزيع الفعلي يختلف عن `provisional_split` الذي رآه الجهاز، ولو بجزء | الدفعتان محفوظتان، والزائد للقسط التالي ثم رصيد دائن | `ALLOCATION_DIFFERS`، ويُنبَّه المدير |
| بيع آخر قطعة من جهازين | الكمية بعد الحركة أقل من صفر | البيعان مقبولان، والكمية سالبة | `NEGATIVE_STOCK` |
| نفس الـ IMEI بيع مرتين | للقطعة حركة بيع سابقة غير معكوسة | العقدان محفوظان وفعالان، ودفعاتهما تعمل | `DUPLICATE_SERIAL_SALE` على الثاني، أولوية عالية |
| تعديل زبون من جهازين | مقارنة `effective_at` لكل حقل | الأحدث لكل حقل (ADR-0015) | لا يوجد، والقيمة القديمة في `entity_changes` |
| دفعة على عقد أُلغي (الإلغاء وصل أولاً) | حالة العقد `cancelled` | الدفعة محفوظة وتدخل الصندوق، بدون توزيع | `PAYMENT_ON_CANCELLED`، أولوية عالية |
| دفعة على عقد أُلغي (الدفعة وصلت أولاً) | الإلغاء يحمل `seen_payment_ids`، وفي السيرفر دفعة ليست فيها | الإلغاء يُطبق، والدفعة وتوزيعها محفوظان | `UNSEEN_PAYMENT_ON_CLOSE`، أولوية عالية |

«الثاني» يعني الثاني **وصولاً** للسيرفر. قد يكون الأول بيعاً في الواقع، ولذلك يعرض البند `occurred_at` للاثنين والقرار للمدير.

### حالات إضافية وجدتها أثناء التصميم

| الحالة | السلوك |
|---|---|
| عكس نفس الدفعة من جهازين | الثاني محفوظ بلا أثر على التوزيع، ومراجعة `DOUBLE_REVERSAL` |
| رقم وصل مكرر (قاعدة منسوخة مثلاً) | الدفعتان محفوظتان، ومراجعة `DUPLICATE_RECEIPT_NO` |
| دفعة متأخرة على عقد `rescheduled` | محفوظة وتدخل الصندوق بدون توزيع، ومراجعة `PAYMENT_ON_RESCHEDULED`. المدير يوجهها للعقد الجديد |
| دفعة متأخرة على عقد سُدد مبكراً | لا توجد سعة باقية، فتصير رصيداً دائناً، ومراجعة لاختلاف التوزيع |
| إعادة جدولة أو تسديد مبكر وهناك دفعة لم يرها الجهاز | نفس فحص `seen_payment_ids` ونفس بند المراجعة |
| إلغاء نفس العقد من جهازين | الثاني يُسجل بلا أثر، ومراجعة |
| دفعة من محصّل بعد نقل الزبون عنه | تُقبل وتُوزَّع، ومراجعة `COLLECTOR_NOT_ASSIGNED` |
| دفعة لوردية مغلقة | محفوظة، ومراجعة `LATE_SHIFT_ENTRY` بالفرق |
| دفعة على عقد مرفوض | `rejected_operations` برمز `PARENT_MISSING` و `has_money = true` |
| عمليات من جهاز موقوف | محجوزة لموافقة المالك |
| عمليات بعد انتهاء الترخيص | تُستقبل بشكل عادي |
| مستخدم أُوقف وله عمليات قديمة | المالية تُقبل مع مراجعة، وغير المالية تُرفض إذا كان `effective_at` بعد الإيقاف |

### ما أثبتته المرحلة 1
كل الصفوف أعلاه لها اختبار مع PostgreSQL و PowerSync حقيقيين، **عدا** هذه:

| الحالة | السبب |
|---|---|
| إعادة الجدولة وكل ما يخص `PAYMENT_ON_RESCHEDULED` | تُبنى في المرحلة 4 |
| `LATE_SHIFT_ENTRY` | الورديات في المرحلة 5 |
| موافقة المالك على عمليات جهاز موقوف، و«إعادة التطبيق» | العمليات محفوظة كاملة، والشاشة في المرحلة 2 |
| عمليات بعد انتهاء الترخيص | الترخيص في المرحلة 2 |
| مستخدم أُوقف وله عمليات قديمة | إدارة المستخدمين في المرحلة 2 |
| رفض أكثر من 800 زبون لمحصّل | شاشة التخصيص في المرحلة 3 |
| `CREDIT_NEGATIVE` | مكتوب كحماية، ولا يمكن الوصول إليه قبل صرف الرصيد الدائن |

## 4. حدود يجب معرفتها

- **الرفع يسبق التنزيل.** ما دام في الطابور عمليات، لا يستلم الجهاز بيانات جديدة. لذلك رفع العمليات سريع وصغير، والصور في طابور منفصل.
- **المزامنة الأولى** لمحل كبير تحتاج وقتاً، وتقفل الكتابة المحلية لثوانٍ عند تطبيقها. نعرض شاشة تقدم، ولا نسمح بالبيع قبل اكتمالها أول مرة.
- **نشر streams جديد** يعيد تنزيل كل شيء لكل الأجهزة (ADR-0003).
- **الجهاز لا يرى حركات الأجهزة الأخرى وهو مقطوع.** كشف IMEI المكرر ونقص المخزون محلياً تنبيه مبكر فقط، والحكم النهائي للسيرفر.
