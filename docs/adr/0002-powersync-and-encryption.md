# ADR-0002: ‏PowerSync وتشفير SQLite

> **تحديث 2026-12-24:** تطبيق المحل صار Electron مع `@powersync/node` (ADR-0017)، فسقط شرط Flutter على Windows. يبقى هذا القرار سارياً للموبايل، ومعه قاعدة إثبات التشفير لكل التطبيقات.

## السياق
المواصفات تشترط التحقق من دعم PowerSync لـ Flutter على Windows ومن التشفير على كل المنصات قبل اعتماد المكدس، والتوقف عند وجود عائق.

## نتيجة التحقق: لا يوجد عائق موثّق

| السؤال | الجواب | المصدر |
|---|---|---|
| Flutter على Windows | مدعوم، Windows 10 فما فوق (x86-64 و x86 و ARM64) | [Supported Platforms](https://docs.powersync.com/resources/supported-platforms.md) |
| Android / iOS | Android 7.0 فما فوق / iOS 13 فما فوق | نفس المصدر |
| التشفير | مدمج في `powersync` 2.x عبر `EncryptionOptions`، مع SQLite3MultipleCiphers لكل المنصات الأصلية | [Data Encryption](https://docs.powersync.com/client-sdks/advanced/data-encryption.md) |
| ترخيص السيرفر | Apache-2.0 | [LICENSE](https://github.com/powersync-ja/powersync-service/blob/main/LICENSE) |
| حجم البيانات | أداء جيد حتى مليون صف لكل جهاز | [Performance and Limits](https://docs.powersync.com/resources/performance-and-limits.md) |

**هذا دعم موثّق وليس مجرّباً عندنا.** تشفير تطبيق المحل داخل Electron جُرّب ونجح (ADR-0017). إثبات Android يأتي مع أول نسخة موبايل. إذا فشل نتوقف ونعرض البدائل.

## القرار
- نستخدم `powersync` 2.x مع `source: sqlite3mc`. في pub workspace يوضع الإعداد في `pubspec.yaml` الجذري.
- **فحص إجباري عند كل تشغيل:** وثائق `sqlite3` تحذر من أن Dart قد يحمّل بصمت SQLite النظام غير المشفرة. وفي تطبيق المحل، وضع المفتاح متأخراً يجعل القاعدة لا تُفتح ثانية (ADR-0017). `PRAGMA cipher` وحده لا يكفي لأنه قد يذكر الخوارزمية الافتراضية حتى بدون مفتاح. لذلك يقرأ التطبيق أول بايتات الملف نفسه، ويرفض العمل إذا وجد `SQLite format 3`.
- اختبار آلي يقرأ أول بايتات الملف ويتأكد أنه ليس قاعدة مكشوفة، ويحاول فتحه بمفتاح خاطئ ويجب أن يفشل، ثم يغلقه ويفتحه بالمفتاح الصحيح ويجب أن ينجح.
- نستخدم **Sync Streams** (`edition: 3`) وليس Sync Rules القديمة.
- `disable_telemetry_sharing: true` في إعداد السيرفر، لأن الإرسال مفعّل افتراضياً.

## البدائل إذا فشل الإثبات
1. نفس PowerSync مع `source: sqlcipher4`.
2. قاعدة Drift مشفرة مع محرك مزامنة خاص بنا. كلفته ومخاطره أعلى بكثير.
