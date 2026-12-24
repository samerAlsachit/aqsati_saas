# ADR-0001: المكدس والإصدارات

## السياق
المواصفات تحدد التقنيات وتطلب أحدث إصدار مستقر بعد مراجعة المصادر الرسمية. فُحصت الإصدارات يوم 2026-12-24.

## القرار

| الجزء | الإصدار | ملاحظة |
|---|---|---|
| Electron | 45.x | تطبيق المحل، راجع ADR-0017 |
| React / Vite | 19.x / 8.x | واجهة تطبيق المحل |
| `@powersync/node` | 1.4.1 | تطبيق المحل، مع `better-sqlite3-multiple-ciphers` 13.2.0 |
| Flutter / Dart | 3.50.4 / 3.14.4 | الموبايل فقط. حزمة `powersync` تحتاج Dart 3.10 فما فوق |
| `powersync` (Dart) | 2.6.5 | `powersync_core` و `powersync_sqlcipher` موقوفتان |
| PowerSync Service | 1.31.1 | أحدث إصدار مستقر، وليس `-next` |
| Node.js | 26 LTS | |
| NestJS | 12.x | |
| Next.js | 16.x | |
| TypeScript | **6.0.x** | وليس 7.1: ‏NestJS CLI 12.1 يعتمد `~6.0.2`، وأدواته تحتاج decorator metadata |
| PostgreSQL | **18.x** | وليس 19: أعلى إصدار في اختبارات PowerSync الرسمية هو 18 |
| Redis | 8.x | للـ BullMQ فقط |
| BullMQ | 6.x | |
| pnpm | 12.x | workspaces للـ TypeScript |
| تخزين الملفات | SeaweedFS | مستودع MinIO مؤرشف منذ نيسان 2026، راجع ADR-0013 |

الأرقام الدقيقة تُثبَّت في lockfiles في المرحلة 1.

### اختيارات المهندس
- **الوصول للقاعدة:** SQL migrations صريحة، واستعلامات SQL مباشرة عبر `pg` مع مساعد صغير للمعاملات. RLS والصلاحيات والـ triggers أهم عندنا من راحة ORM كامل. (كان المقترح Kysely، وتبيّن في المرحلة 1 أن الاستعلامات قليلة وواضحة ولا تحتاج طبقة إضافية.)
- **السيرفر:** Modular Monolith في عملية API وعملية worker من نفس الكود.
- **حالة Flutter (الموبايل):** ‏Riverpod مع استعلامات SQL مباشرة عبر `powersync`. لا ORM محلي في البداية.
- **الكردية:** السورانية (`ckb`) بالحروف العربية و RTL. هذا **افتراض** يحتاج تأكيدك.

## النتائج
- Flutter لا يحتوي ترجمة مدمجة لعناصره بالكردية. نقيّم حزمة `flutter_kurdish_localization` أو نكتب delegates خاصة بنا في المرحلة 2.
- ترقية TypeScript 7 و PostgreSQL 19 مؤجلة إلى أن تدعمهما الأدوات المذكورة.
