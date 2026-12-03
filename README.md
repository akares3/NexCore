# NexCore — Business OS by NexSolutions

نظام تشغيل بيزنس محلي (**Offline-First · Agent-Native · Everything-is-a-Plugin**): نواة مالية وأمنية ثابتة (`Launcher` + متجر إضافات + أمان + دفتر أستاذ موحد `NexBooks` + مركز تقارير `NexReports`)، وكل نشاط تجاري (كاشير، مطبخ، مخازن، عملاء، وقريباً عهد/مقاولات/موبيليا) عبارة عن **إضافة اختيارية مستقلة** مقفولة على السيرفر والـ `MCP` والواجهة.

## بوابة التوثيق الموحدة (`Single Source of Truth`)
1. [OWNER_VISION.md](./OWNER_VISION.md) — بوصلة رؤية المؤسس وقراراته التجارية والأمنية.
2. [AGENTS.md](./AGENTS.md) — الدستور الهندسي الوحيد لوكلاء الذكاء الاصطناعي وقواعد التواصل.
3. [PROJECT_STATUS.md](./PROJECT_STATUS.md) — الوضع الحي وآخر مرحلة مختومة والخطوة القادمة.
4. [openspec/config.yaml](./openspec/config.yaml) — المواصفات الحية ومقترحات المراحل النشطة.
5. [docs/00-INDEX.md](./docs/00-INDEX.md) — فهرس مجلدات التوثيق (`business` · `architecture` · `history`).

## أوامر التشغيل والفحص
| الأمر | الوظيفة |
| :--- | :--- |
| `pnpm start` | تشغيل الواجهة والسيرفر المحلي |
| `pnpm verify` | فحص الأنواع + القواعد + كل الاختبارات + البناء |
| `bash scripts/lint-forbidden.sh` | حظر أي تجاوز لأنواع الكود أو الفحص |
| `pnpm lint:boundaries` | فحص حدود الإضافات (ممنوع SQL مباشر على جداول النواة) |
| `pnpm lint:parity` | فحص التكافؤ التام بين الويب والـ CLI والـ MCP |
| `node scripts/verify-signoff.mjs --phase 10` | التحقق التشفيري من ختم المرحلة 10 المختومة |
| `pnpm docs:sync && pnpm docs:check` | مزامنة وفحص تطابق التوثيق (`DOCS_OUT_OF_SYNC`) |
