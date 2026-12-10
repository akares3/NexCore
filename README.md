# NexCore — Business OS by NexSolutions

نظام تشغيل بيزنس محلي (**Offline-First · Agent-Native · Everything-is-a-Plugin**): نواة مالية وأمنية ثابتة (`Launcher` + متجر إضافات + أمان + دفتر أستاذ موحد `NexBooks` + مركز تقارير `NexReports`)، وكل نشاط تجاري (كاشير، مطبخ، مخازن، عملاء، وإضافات قطاعية) عبارة عن **إضافة اختيارية مستقلة** مقفولة على السيرفر والـ `MCP` والواجهة.

## بوابة التوثيق الموحدة (`Single Source of Truth`)
1. [OWNER_VISION.md](./OWNER_VISION.md) — بوصلة رؤية المؤسس وقراراته التجارية والأمنية.
2. [AGENTS.md](./AGENTS.md) — الموجّه الهندسي لنظام المسارين (`Fast Track` / `Protected Track`) والخطوط الحمراء.
3. [PROJECT_STATUS.md](./PROJECT_STATUS.md) — الوضع الحي وآخر مرحلة مختومة والخطوة القادمة.
4. [openspec/specs/](./openspec/specs/) — المواصفات الحرفية الحية لكل خاصية في النظام.
5. [docs/00-INDEX.md](./docs/00-INDEX.md) — فهرس مجلدات التوثيق (`business` · `architecture` · `history`).

## أوامر التشغيل والفحص
| الأمر | الوظيفة |
| :--- | :--- |
| `pnpm start` | تشغيل الواجهة والسيرفر المحلي |
| `pnpm gate:fast` | بوابة المسار السريع (`typecheck` + `lint` + `parity` + `boundaries` + `forbidden` + اختبارات الوحدة/التكامل + `build` + `docs:check`) |
| `pnpm gate:full` | البوابة الشاملة (`gate:fast` + `test:mutation` + `weigh:dist` + `Playwright E2E` + `verify-signoff`) |
| `pnpm test:e2e` | تشغيل اختبارات المتصفح الحي (`Playwright E2E` شاملة اليوم الذهبي المحاسبي) |
| `pnpm docs:check` | فحص تطابق التوثيق مع آخر مرحلة مختومة (`DOCS_OUT_OF_SYNC`) |
