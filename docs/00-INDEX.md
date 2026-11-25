# NexCore ERP — فهرس التوثيق الشامل (NexSolutions)

> **الشركة:** **NexSolutions**  
> **المنصة الأساسية:** **NexCore** — نظام تشغيل بيزنس وإدارة موارد مؤسسية (`Business OS & Modular ERP`, `Everything-is-a-Plugin`, `Offline-First`, `Agent-Native`) مبني خصيصاً للسوق المصري ومتعدد القطاعات عبر الإضافات.  
> **الحالة الموثّقة:** النواة ونظام تشغيل البيزنس ومحرك الذكاء الاصطناعي موقّعة ومختومة رسمياً (**`phase-0-accepted` → `phase-9-accepted`** على الكوميت `9a1fcf4` — **61 جدول**، **16 قفل حماية `Triggers`**، **35 حساب محاسبي**، **7 أدوار**، **66 صلاحية**، جلسات `HttpOnly` محمية، هوية `Espresso-Fiori` في `packages/ui`، **`OS App Launcher`** + **`Developer PIN Gate`** + **`Persistent Plugin Manager`** + **`NexPilot MCP & Creator Studio`**)؛ والمرحلة النشطة التالية هي **`Phase 10` (`ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore`)**.
> **لأي محادثة AI جديدة أو للمؤسس:** ابدأ من [OWNER_VISION.md](../OWNER_VISION.md) ثم [PROJECT_STATUS.md](../PROJECT_STATUS.md) أو افتح [خريطة الفهم التفاعلية (`nexcore-map.html`)](./nexcore-map.html).

---

## 🧭 خريطة ملفات التوثيق (متوافقة مع Obsidian)

| الملف | الوظيفة والجمهور المستهدف |
| :--- | :--- |
| [OWNER_VISION.md](../OWNER_VISION.md) | **البوصلة الحية لرؤية المؤسس (`North Star`):** تحسم هوية `NexCore` كـ `Business OS`، متجر الإضافات، قفل `Developer PIN`، الدفتر الموحد، و`NexPilot` — وتُحدَّث مع كل توجيه جديد من المؤسس. |
| [PROJECT_STATUS.md](../PROJECT_STATUS.md) | **نقطة الدخول الفورية لأي شات جديد:** يلخّص آخر ختم (`phase-9-accepted`)، ما يعمل اليوم، وخريطة المجلدات بما فيها `openspec/`. |
| [خريطة فهم NexCore للمؤسس (`nexcore-map.html`)](./nexcore-map.html) | **لوحة تفاعلية أوفلاين 100% لغير المبرمجين (`Understand-Anything`):** تشرح وحدات السيستم ومسارات الفلوس والأمان + جولة 6 خطوات + خريطة المراحل `0 → 12`. |
| [[PROCESS\|دستور العمل داخل Antigravity Swarm + OpenSpec (PROCESS)]] | **نظام التشغيل والتطوير الصارم (`Neon` + `Hydrogen` + `OpenSpec`):** فصل التخطيط والبناء والمراجعة المستقلة بـ 0 مجاملة، التوقيع المشفّر عبر Antigravity، وقائمة الـ 13 مستودع المرجعية في `D:\Brave Downloads\Gits`. |
| [[01-EXECUTIVE-PITCH\|01 — العرض التجاري (Executive Pitch)]] | **ابعته أو اعرضه على الشركاء والتجار (`Vendors`):** المشكلة والحل، الفرق بين ERP وPOS وCRM ببساطة، ميزة **NexPilot** بربط أدوات الذكاء الاصطناعي بضغطة زر، الباقات المقترحة، وإجابات أصعب أسئلة التجار. |
| [[02-PRODUCT-CATALOG-AND-CONTROLS\|02 — كتالوج القدرات ومصفوفة الرقابة]] | **الحالة الفعلية المصدّقة (`Phase 0–9`) vs خريطة `Phase 10 → Phase 12` بأمانة 100%:** كيف تسمّع كل الموديولات في بعض أوتوماتيك + مصفوفة منع السرقة والتلاعب في الكاشير والمخازن وأمان الـ AI Agents. |
| [[03-HARNESS-AND-PLUGIN-ARCHITECTURE\|03 — معمارية النواة وEverything-is-a-Plugin وNexPilot]] | **كيف نبني نظاماً مرناً بدون كسر:** فصل النواة المالية عن الـ Plugins + محرك `deepseek-harness` (`Context`, `inject`, `effect()`, `CapabilitySeams`) + معمارية **NexPilot** (`t3code` + `codegraph` + `ponytail`) بـ `Strict PIN Gate`. |
| [[04-OPERATIONS-AND-DEPLOYMENT-GUIDE\|04 — دليل التشغيل والتركيب عند العملاء]] | **التشغيل الفعلي في محلات القاهرة (`Hybrid Offline-First`):** تطبيق Windows دبل كليك (`Electron`) + الطابعة الحرارية `80mm/58mm` + موبايل المالك على `/pulse` + السحابة المعزولة `Supabase` + النسخ الاحتياطي والاسترجاع `AES-256-GCM`. |
| [[05-EXECUTION-ROADMAP\|05 — خريطة المراحل الرسمية (`Phase 0 → Phase 12`)]] | **مسار «صفر إعادة شغل» المرجعي على مسطرة `ERPNext`:** `Phase 0–7` مختومة رسمياً ← `packages/ui` (`Espresso-Fiori` + `Twenty` UX لـ `NexCRM`) في `Phase 8` ← `NexPilot` في `Phase 9` ← `ERPNext Layer A` + `NexPulse` في `Phase 10` ← `Electron + Printer + Supabase` في `Phase 11` ← `v2.6` والنموذج الأوفلاين في `Phase 12`. |
| [[06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX\|06 — مصفوفة المقارنة والدمج مع ERPNext و Twenty و SAP و Odoo]] | **مرجع التحليل المعماري رقم 1:** كل قرار معماري أو مالي يُقارن بـ **`D:\Brave Downloads\Gits\erpnext`** (ومرجع **`twenty`** البسيط لـ `NexCRM`) — ما ندمجه بأسلوب Clean-Room TypeScript بدون لمس الـ 61 جدول، ما نؤجله لـ `Phase 12 (v2.6)`، وما نرفضه لمنع التضخم (`Anti-Bloat`). |
| [عرض تقديمي تفاعلي قابل للطباعة PDF (`pitch-deck.html`)](./pitch-deck.html) | **ملف HTML أوفلاين 100%:** افتحه على اللابتوب أو الموبايل واعمل `Ctrl+P → Save as PDF` لإرساله للشركاء والتجار فوراً. |

---

## 🧩 عيلة منتجات NexSolutions (`NexCore Suite`)

كل موديول في **NexCore** عبارة عن **Plugin مستقل** يتفعّل أو يتقفل حسب نشاط العميل عبر `Everything-is-a-Plugin Runtime`، لكنهم جميعاً يشتغلوا على **نفس النواة المالية والمخزنية الواحدة**:

| المنتج / الـ Plugin | الوظيفة الأساسية | الحالة الفعلية اليوم |
| :--- | :--- | :--- |
| **NexCore** | النواة المركزية: الأمان (66 صلاحية)، سجل الرقابة (`Audit Log`)، النسخ الاحتياطي المشفّر (`AES-256-GCM`)، **شاشة `OS App Launcher`** + **متجر الإضافات** + **قفل المطور `Developer PIN Gate`** + **`Persistent Plugin Manager`**. | ✅ **موقّعة رسمياً حتى `phase-9-accepted`** (`9a1fcf4`) |
| **NexCash** | نقطة البيع والكاشير (`POS`): باركود، ألوان/مقاسات، فئات العملة المصرية (`200/100/50/20`)، قفل الأسعار، حدود الخصم، التقفيل الأعمى (`Blind Close`)، والطباعة الحرارية. | ✅ **موقّعة في `Phase 7`** (أمان الـ PIN، الوصفات، الإضافات، و12% خدمة صالة)؛ إعادة التصميم بـ `Espresso-Fiori` في **`Phase 8`**، والطابعة الإنتاجية في **`Phase 11`** |
| **NexStock** | المخازن وتعدد الفروع والمشتريات: «كام قطعة وفي أنهي فرع؟»، الموردين، المشتريات بضريبة المدخلات، الجرد، تحويلات بخطوتين (إرسال ← استلام)، وتنبيهات النواقص. | ✅ **موقّعة في `Phase 7`** (ذرّية المشتريات والسداد مع GL، وقيد عجز التحويل `Stock-vs-GL Parity`) |
| **NexBooks** | المحاسبة والضرائب والتقارير: شجرة الـ 35 حساب، القيود التلقائية، ضريبة `VAT`، المصروفات، تقفيل الشهر، وتصدير **Excel (`XLSX`) و`CSV` حقيقي** أوفلاين. | ✅ **مبنية وموقّعة**؛ إضافة تقارير `ERPNext` (`Balance Sheet`, `GL Detail`, `AR/AP Aging`, `Gross Profit`, `Ledger Preview`) في **`Phase 10`** |
| **NexCRM** | إدارة العملاء والولاء البسيطة: بحث بآخر 4 أرقام موبايل، سجل المشتريات، تصنيف `VIP`، نقاط ولاء، ورابط `WhatsApp`. | ✅ **موقّعة (`Phase 7, 8, 9`)** — فلاتر ذكية و`Timeline` بسيط، ومفكوكة الارتباط تماماً عن `NexCash` |
| **NexKitchen** | موديول اختياري للمطاعم والكافيهات: شاشة المطبخ والبار (`KDS`)، الطاولات، الريسبي بدقة الملي-قرش، إعادة التحضير (`Refire`)، وعهدة الطيارين (`COD`). | ✅ **مبني في النواة**؛ فتح واجهة الوصفات وخريطة الطاولات وعهدة الطيارين في **`Phase 10`** |
| **NexPulse** | لوحة المالك على الموبايل (`Owner Mobile PWA`): متابعة المبيعات والورديات والضريبة وأرصدة مخازن كل الفروع بمطابقة **0 قرش فرق** + اعتماد مقترحات `NexPilot`. | 🟡 **المحرك الأوفلاين مبني**؛ الأيقونات والربط الحي `/pulse` بهوية `packages/ui` في **`Phase 10`** |
| **NexPilot** | مساعد الذكاء الاصطناعي المحلي الآمن (`t3code` + `codegraph` + `ponytail`): ماسح CLI Agents على Windows + سيرفر MCP قياسي (`JSON-RPC 2.0` عبر `stdio` و`/mcp`) + ربط بضغطة زر (`nexcore-erp Skills`) + `Strict PIN Gate` + **استوديو المطور** (`Creator`). | ✅ **موقّعة ومختومة رسمياً في `Phase 9`** (`phase-9-accepted` — `9a1fcf4` · `ADR-015` · `ADR-020`؛ مقبس `minimind` في `Phase 12`) |

---

## 📚 مراجع معمارية وتقنية داخل المستودع

- **سجل القرارات المعمارية (`ADRs`):** [docs/adr/](file:///d:/Brave%20Downloads/NexCore/docs/adr)
  - القرارات الأساسية المعتمدة والمختومة: `ADR-001` حتى `ADR-013` (ثابتة بدون تعديل).
  - قرارات التوسعة والإطلاق (`Phase 7 → Phase 12`):
    - [ADR-014 — تطبيق Windows Electron والطابعة الحرارية ثنائية النقل + NexPulse `/pulse` (`Phase 10–11`)](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-014-desktop-electron-and-thermal-printer.md)
    - [ADR-015 — محرك NexPilot (`t3code` + `codegraph` + `ponytail`) + MCP `JSON-RPC 2.0` + `Skills` (`Phase 9`)](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md)
    - [ADR-016 — نظام التصميم الموحّد `packages/ui` (`NexCore Espresso-Fiori` — `Phase 8`)](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-016-espresso-fiori-design-system-and-ux.md)
    - [ADR-017 — التوسع المستوحى من `ERPNext` (`Layer A` في `Phase 10` + `v2.6 Layer B` في `Phase 12`)](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-017-erpnext-inspired-erp-core-expansion.md)
    - [ADR-018 — تأمين الجلسات والذرّية ومعمارية `Everything-is-a-Plugin` (`Phase 7` — موقّعة)](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-018-phase7-harness-security-and-webshell.md)
    - [ADR-019 — نظام التصميم `packages/ui` (`Espresso-Fiori`) وتجربة `NexCRM` (`Phase 8` — موقّعة)](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-019-phase8-ui-package-and-nexcrm-ux.md)
    - [ADR-020 — نظام تشغيل البيزنس `NexCore Business OS`، مدير الإضافات الدائم، بوابة `Developer PIN` ومحرك `NexPilot` (`Phase 9` — موقّعة)](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md)
- **المواصفات الحية (`OpenSpec`):** [openspec/specs/](file:///d:/Brave%20Downloads/NexCore/openspec/specs) و[openspec/config.yaml](file:///d:/Brave%20Downloads/NexCore/openspec/config.yaml).
- **خطط المراحل وتقارير المراجع المستقل:** [docs/phases/](file:///d:/Brave%20Downloads/NexCore/docs/phases) (من ضمنها [phase-9-plan.md](file:///d:/Brave%20Downloads/NexCore/docs/phases/phase-9-plan.md)) و [docs/reviews/phase-8-review.md](file:///d:/Brave%20Downloads/NexCore/docs/reviews/phase-8-review.md) و [docs/reviews/phase-9-review.md](file:///d:/Brave%20Downloads/NexCore/docs/reviews/phase-9-review.md).
- **الخرائط المعمارية الأوفلاين:** [docs/diagrams/](file:///d:/Brave%20Downloads/NexCore/docs/diagrams) (من ضمنها [phase-8.html](file:///d:/Brave%20Downloads/NexCore/docs/diagrams/phase-8.html) و [phase-9.html](file:///d:/Brave%20Downloads/NexCore/docs/diagrams/phase-9.html)) و[docs/nexcore-map.html](file:///d:/Brave%20Downloads/NexCore/docs/nexcore-map.html).
- **الخطة التأسيسية المعتمدة (`v2.5`):** [nexcore_master_plan_v2.5.md](file:///d:/Brave%20Downloads/NexCore/nexcore_master_plan_v2.5.md).
- **تاجات القبول الرسمية:** **`phase-0-accepted` ← `phase-9-accepted`** (تم التوقيع الرسمي عبر `antigravity-reviewer`).
