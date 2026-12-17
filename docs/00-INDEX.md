# NexCore ERP — فهرس التوثيق الشامل (NexSolutions)

> **المنصة:** **NexCore** — نظام تشغيل بيزنس محلي (**Offline-First · Agent-Native · Everything-is-a-Plugin**).  
> **الأساس المختوم:** **`phase-0-accepted` → `phase-14-accepted`** (`231` إجراءً موحداً · `9` إضافات رسمية · ترحيلات `v2.6`/`v2.7` إضافية بـ `0` تعديل على الـ 16 Trigger · نظام المسارين + `Playwright E2E`).  
> **البداية لأي محادثة AI أو للمؤسس:** [OWNER_VISION.md](../OWNER_VISION.md) ← [AGENTS.md](../AGENTS.md) ← [PROJECT_STATUS.md](../PROJECT_STATUS.md) ← [openspec/specs/](../openspec/specs/).

---

## 1. مجلد البيزنس والعرض (`docs/business/`)
| الملف | الوظيفة والجمهور المستهدف |
| :--- | :--- |
| [دليل اليوم الذهبي المحاسبي (`GOLDEN-ACCOUNTING-DAY-GUIDE.md`)](./business/GOLDEN-ACCOUNTING-DAY-GUIDE.md) | دليل عملي من 10 خطوات بالأرقام المحسوبة بالقرش ليتحقق المؤسس بنفسه من دقة التقارير الستة بـ `0.00 ج.م` فرق. |
| [خارطة المؤجلات لما بعد `.exe` (`ROADMAP-AND-BACKLOG.md`)](./business/ROADMAP-AND-BACKLOG.md) | سجل منظّم لـ `NexPilot v2` وتوسعات `ERP` وإضافات `Wave 13D` و`V1.1 ETA` و`V2` القطاعية والأفكار المستقبلية. |
| [العرض التجاري (`01-EXECUTIVE-PITCH.md`)](./business/01-EXECUTIVE-PITCH.md) | العرض التجاري للشركاء والتجار، الفرق بين `POS / ERP / CRM`، الباقات، وإجابات أصعب أسئلة السوق. |
| [كتالوج القدرات والرقابة (`02-PRODUCT-CATALOG-AND-CONTROLS.md`)](./business/02-PRODUCT-CATALOG-AND-CONTROLS.md) | التكامل الآلي بين الوحدات (`Stock-vs-GL Parity` بـ 0 قرش فرق) ومصفوفة منع السرقة وحوكمة الـ AI. |
| [العرض التقديمي القابل للطباعة (`pitch-deck.html`)](./business/pitch-deck.html) | عرض تقديمي HTML أوفلاين 100% جاهز للطباعة `PDF` فوراً. |

---

## 2. مجلد المعمارية والحوكمة (`docs/architecture/`)
| الملف | الوظيفة |
| :--- | :--- |
| [دستور المسار المحمي (`PROCESS.md`)](./architecture/PROCESS.md) | مرجع المسار المحمي فقط (`Clarify Gate` ← `OpenSpec` ← `Swarm` ← `Playwright E2E` + `pnpm gate:full` ← المراجع المستقل بدون `fork` ← التوقيع والأرشفة). |
| [معمارية النواة وEverything-is-a-Plugin وNexPilot (`03-HARNESS-AND-PLUGIN-ARCHITECTURE.md`)](./architecture/03-HARNESS-AND-PLUGIN-ARCHITECTURE.md) | النواة المحمية vs محرك `NexCorePluginRuntime`، الـ 8 إضافات، قفل `403 PLUGIN_DISABLED`، المقابس الخمسة، الأحداث، وسجل الواجهة `ClientPluginRegistry`. |
| [دليل التشغيل والتركيب (`04-OPERATIONS-AND-DEPLOYMENT-GUIDE.md`)](./architecture/04-OPERATIONS-AND-DEPLOYMENT-GUIDE.md) | التشغيل الأوفلاين على Windows، الشبكة المحلية، الطابعة الحرارية، السحابة المعزولة `Supabase`، والنسخ الاحتياطي `AES-256-GCM` واسترجاعه الآمن. |
| [خارطة التنفيذ (`05-EXECUTION-ROADMAP.md`)](./architecture/05-EXECUTION-ROADMAP.md) | المسار المرقّم `Phase 0–12` ← `المحطة 1` ← `Phase 13-Core` ← `وقفة النظافة وNexCash` ← `Phase 14 (NexCore-Setup.exe)` ← ما بعد الإطلاق. |
| [مصفوفة المقارنة مع ERPNext وTwenty (`06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md`)](./architecture/06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md) | مقارنة Clean-Room مع `ERPNext` و`Twenty` و`SAP Fiori` وتغطية `Layer A` مقابل `Phase 13-Core` وما بعد الإطلاق. |
| [دستور التصميم والواجهة (`DESIGN.md`)](./architecture/DESIGN.md) | نظام ألوان `Espresso-Fiori` وDark Mode WCAG 2.2 AA، ثبات الشريط الأيسر `52px`، ومعايير `Zero AI-Slop` للـ `AR/EN`. |
| [سجل القرارات المعمارية (`adr/`)](./architecture/adr/ADR-025-phase14-nexcustody-non-pos-erp.md) | `ADR-001` حتى `ADR-025` (القرارات المعمارية الموثقة). |

---

## 3. أرشيف المراحل المختومة (`docs/history/`)
> **سجل تاريخي ساكن للمراحل المختومة `phase-0-accepted` ← `phase-14-accepted` (من المرحلة 10 فصاعداً تعيش مواصفات التغييرات المؤرشفة داخل `openspec/changes/archive/`، ولا تُنتَج رسوميات `.mmd/.html` جديدة من المرحلة 13 فصاعداً).**
- **تقارير المراجع المستقل:** [phase-7-review.md](./history/reviews/phase-7-review.md) · [phase-8-review.md](./history/reviews/phase-8-review.md) · [phase-9-review.md](./history/reviews/phase-9-review.md) · [phase-10-review.md](./history/reviews/phase-10-review.md) · [phase-11-review.md](./history/reviews/phase-11-review.md) · [phase-12-review.md](./history/reviews/phase-12-review.md) · [phase-13-review.md](./history/reviews/phase-13-review.md) · [phase-14-review.md](./history/reviews/phase-14-review.md)
- **خطط المراحل التاريخية (`7–9`):** [phase-7-plan.md](./history/phases/phase-7-plan.md) · [phase-8-plan.md](./history/phases/phase-8-plan.md) · [phase-9-plan.md](./history/phases/phase-9-plan.md)
- **أرشيف الخرائط المعمارية (`0–12` فقط):** [phase-8.html](./history/diagrams/phase-8.html) · [phase-9.html](./history/diagrams/phase-9.html) · [phase-10.html](./history/diagrams/phase-10.html) · [phase-11.html](./history/diagrams/phase-11.html) · [phase-12.html](./history/diagrams/phase-12.html)
