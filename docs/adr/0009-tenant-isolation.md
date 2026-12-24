# ADR-0009: عزل المحلات

## القرار: أربع طبقات مستقلة

### 1. مستخدمو القاعدة
| المستخدم | الصلاحية |
|---|---|
| `app_owner` | يملك الجداول، للـ migrations فقط |
| `app_api` | ‏API والـ worker. لا يملك شيئاً، و `NOBYPASSRLS` |
| `app_platform` | جداول المنصة فقط (محلات، باقات، اشتراكات). لا صلاحية له على جداول المحلات |
| `powersync_repl` | ‏`REPLICATION` + `BYPASSRLS`، و `SELECT` على الجداول المنشورة فقط |

### 2. RLS
```sql
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payments
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
```
- القيمة تُضبط بـ `set_config('app.tenant_id', $1, true)` داخل كل معاملة، فلا تتسرب عبر connection pool.
- `NULLIF` ضروري: بعد انتهاء المعاملة قد ترجع القيمة نصاً فارغاً. بدون سياق لا يظهر أي صف.

### 3. المفاتيح المركبة
فحص المفاتيح الأجنبية في PostgreSQL يتجاوز RLS. لذلك كل مرجع بين جداول المحل مركب: `FOREIGN KEY (tenant_id, contract_id) REFERENCES contracts (tenant_id, id)`. هكذا يستحيل ربط دفعة بعقد محل آخر.

### 4. المزامنة
- PowerSync لا يمر بـ RLS. كل استعلام في Sync Streams مقيد بـ `tenant_id` من التوكن الموقّع.
- نستعمل claims منفصلة لكل نطاق (`shop_tenant_id` و `collector_tenant_id` و `cost_tenant_id`). غيابها يعني صفر صفوف، فالخطأ يغلق الباب ولا يفتحه.
- الـ publication يذكر الجداول بالاسم. ممنوع `FOR ALL TABLES`.
- **لا نستعمل أبداً** `subscription.parameter` أو `connection.parameter` كوسيلة حماية، لأن العميل يتحكم بها.

### فحوص آلية في CI
- أي جدول فيه `tenant_id` بدون RLS و `FORCE` وسياسة يُفشل البناء.
- أي مفتاح أجنبي غير مركب بين جداول المحل يُفشل البناء.
- أي استعلام في الـ streams بدون قيد من التوكن يُفشل البناء.

## حالتان خاصتان
- **الدخول قبل معرفة المحل:** دالة ضيقة تحوّل `shop_code` إلى `tenant_id` من جدول المنصة `tenants` فقط. بعدها يُضبط السياق ويُقرأ المستخدم تحت RLS بشكل عادي. لا نستعمل دالة تتجاوز RLS على جدول المستخدمين، لأن `FORCE` يسري على مالك الجدول أيضاً.
- **دعم المنصة:** الأدمن لا يقرأ بيانات محل إلا بعد موافقة المحل على `support_access_grants` محددة المدة. عندها يعمل بنفس `app_api` وبسياق ذلك المحل، وكل وصول يُسجل.
