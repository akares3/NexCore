# NexCore ERP — فهرس التوثيق الشامل (NexSolutions)

> **المنصة:** **NexCore** — نظام تشغيل بيزنس محلي (**Offline-First · Agent-Native · Everything-is-a-Plugin**).  
> **الأساس المختوم:** **`phase-0-accepted` → `phase-9-accepted`** (+ جولة التثبيت قبل `Phase 10`: الجرد المستمر الحقيقي بـ `0 قرش فرق` + تفعيل `NexCorePluginRuntime` وقفل `403 PLUGIN_DISABLED` والـ 5 مقابس و`ClientPluginRegistry` + توحيد التوثيق).  
> **البداية لأي محادثة AI أو للمؤسس:** [OWNER_VISION.md](../OWNER_VISION.md) ← [AGENTS.md](../AGENTS.md) ← [PROJECT_STATUS.md](../PROJECT_STATUS.md) ← [openspec/config.yaml](../openspec/config.yaml).

---

## 1. مجلد البيزنس والعرض (`docs/business/`)
| الملف | الوظيفة والجمهور المستهدف |
| :--- | :--- |
| [خريطة الفهم التفاعلية (`nexcore-map.html`)](./business/nexcore-map.html) | لوحة تفاعلية أوفلاين 100% للمؤسس غير المبرمج تشرح مسارات الفلوس والأمان والمراحل (`0 → 12`) فوق [knowledge-graph.json](./business/understand/knowledge-graph.json). |
| [العرض التجاري (`01-EXECUTIVE-PITCH.md`)](./business/01-EXECUTIVE-PITCH.md) | العرض التجاري للشركاء والتجار، الفرق بين `POS / ERP / CRM`، ميزة `NexPilot`، الباقات، وإجابات أصعب أسئلة السوق. |
| [كتالوج القدرات والرقابة (`02-PRODUCT-CATALOG-AND-CONTROLS.md`)](./business/02-PRODUCT-CATALOG-AND-CONTROLS.md) | التكامل الآلي بين الوحدات (`Stock-vs-GL Parity` بـ 0 قرش فرق) ومصفوفة منع السرقة وحوكمة الـ AI. |
| [العرض التقديمي القابل للطباعة (`pitch-deck.html`)](./business/pitch-deck.html) | عرض تقديمي HTML أوفلاين 100% جاهز للطباعة `PDF` فوراً. |

---

## 2. مجلد المعمارية والحوكمة (`docs/architecture/`)
| الملف | الوظيفة |
| :--- | :--- |
| [دستور العمل والتطوير (`PROCESS.md`)](./architecture/PROCESS.md) | دورة **OpenSpec + Antigravity Swarm** متضمنة بوابتَي **`Clarify`** و**`Goldfish Pre-Code Review`** وقائمة الفحص الأمني ومصفوفة المستودعات المرجعية. |
| [معمارية النواة وEverything-is-a-Plugin وNexPilot (`03-HARNESS-AND-PLUGIN-ARCHITECTURE.md`)](./architecture/03-HARNESS-AND-PLUGIN-ARCHITECTURE.md) | النواة المحمية vs محرك `NexCorePluginRuntime`، الـ 7 إضافات، قفل `403 PLUGIN_DISABLED`، المقابس الخمسة (`Capability Seams`)، الأحداث (`Hooks`)، سجل الواجهة `ClientPluginRegistry`، والباقات المرنة. |
| [دليل التشغيل والتركيب (`04-OPERATIONS-AND-DEPLOYMENT-GUIDE.md`)](./architecture/04-OPERATIONS-AND-DEPLOYMENT-GUIDE.md) | التشغيل الأوفلاين على Windows، الشبكة المحلية، الطابعة الحرارية، السحابة المعزولة `Supabase`، والنسخ الاحتياطي `AES-256-GCM`. |
| [خارطة التنفيذ (`05-EXECUTION-ROADMAP.md`)](./architecture/05-EXECUTION-ROADMAP.md) | المسار المرقّم `Phase 0 → Phase 12` (صفر إعادة شغل) وصولاً إلى `Phase 10` (`ERPNext Layer A` + `/pulse` + `Verify & Restore`). |
| [مصفوفة المقارنة مع ERPNext وTwenty (`06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md`)](./architecture/06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md) | مقارنة Clean-Room مع `ERPNext` و`Twenty` و`SAP Fiori` وما يُدمج الآن مقابل `v2.6` وما يُستبعد منعاً للتضخم. |
| [سجل القرارات المعمارية (`adr/`)](./architecture/adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md) | `ADR-001` حتى `ADR-020` (القرارات المعمارية الموثقة والمختومة). |

---

## 3. أرشيف المراحل المختومة (`docs/history/`)
> **سجل تاريخي ثابت للمراحل المختومة `phase-0-accepted` ← `phase-9-accepted` (من المرحلة 10 فصاعداً تعيش الخطط الحية حصرياً داخل `openspec/changes/`).**
- **تقارير المراجع المستقل:** [phase-7-review.md](./history/reviews/phase-7-review.md) · [phase-8-review.md](./history/reviews/phase-8-review.md) · [phase-9-review.md](./history/reviews/phase-9-review.md)
- **خطط المراحل التاريخية (`7–9`):** [phase-7-plan.md](./history/phases/phase-7-plan.md) · [phase-8-plan.md](./history/phases/phase-8-plan.md) · [phase-9-plan.md](./history/phases/phase-9-plan.md)
- **الخرائط المعمارية الأوفلاين (`0–9`):** [phase-8.html](./history/diagrams/phase-8.html) · [phase-9.html](./history/diagrams/phase-9.html)
