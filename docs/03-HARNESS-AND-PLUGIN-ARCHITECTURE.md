# معمارية النواة المحمية + نظام الـ Plugin Harness ومعمارية `NexPilot`

> **الفلسفة الهندسية:**  
> عايزين **NexCore** يبقى مرن لدرجة إننا نقدر نضيف أو نعدّل أو نقفل أي ميزة لكل عميل كـ **Plugin** (بفكرة الـ `Harness`)، وفي **نفس الوقت** نمنع أي خطأ بشري أو أي **AI Agent** من إنه يكسر الحسابات أو المخازن أو يبوّظ الأبلكيشن — مع تجربة استخدام سهلة جداً (`Zero-Tech Setup`).
>
> **التوجه المعتمد من `Phase 9` ([OWNER_VISION.md](../OWNER_VISION.md) · [phase-9-plan.md](./phases/phase-9-plan.md)):** `NexCore` نظام تشغيل بيزنس — النواة الثابتة = شاشة `Launcher` + متجر الإضافات + الأمان + الدفتر الموحد (`NexBooks`)، وكل نشاط (كاشير/مطبخ/مخازن/عملاء/عهد/مقاولات/موبيليا) **بلجن اختياري**. الطبقة 2 تتوسع بـ: **`Developer PIN Gate`** (`PluginEntitlementProvider` Seam قابلة للترقية) + **`Persistent Plugin Manager`** (`Install/Undo/Restore` من `<NEXCORE_HOME>/plugins/`) + **جسر القيد الموحد** `accounting.journal.postFromPlugin` (بالقرش، متوازن) + عارض **`Schema-Driven UI`** مع فتحة `client_entry` لشاشات React في `Phase 12` + **استوديو توليد الإضافات** للمطور بنمط `creation-recommendations` (`deepseek-harness` MIT).

---

## 1. فصل الطبقات الثلاث (`Kernel → Harness → Plugins`)

```mermaid
flowchart TD
  subgraph L3["الطبقة 3: الـ Plugins القابلة للتبديل والتخصيص (Safe Sandbox)"]
    P1["NexCash Plugin\n(Retail Mode / F&B Mode)"]
    P2["NexStock Plugin\n(Multi-Branch Matrix & Transfers)"]
    P3["NexCRM Plugin\n(Customer History, VIP, WhatsApp)"]
    P4["NexKitchen Plugin\n(KDS, Tables, Delivery COD)"]
    P5["NexPulse & NexPilot\n(Owner Mobile PWA & AI Agent Harness)"]
  end

  subgraph L2["الطبقة 2: بوابة الـ Plugin Harness (packages/plugin-harness & packages/nexpilot)"]
    H1["Plugin Registry & Manifests\nمرتبطة بجدول enabled_modules"]
    H2["UI Plugin Slots + Error Boundaries\nلو Plugin وقع الكاشير يكمل شغل عادي"]
    H3["Dry-Run Proposal Gate\nمسودات AI لا تُنفّذ إلا بـ PIN المالك/المدير"]
    H4["Static Boundary Guard\nيمنع أي SQL مباشر على جداول النواة"]
  end

  subgraph L1["الطبقة 1: النواة المالية المحمية (Protected Kernel — خط أحمر)"]
    K1["packages/database\n61 جدول + 16 Trigger + WAL + FK ON"]
    K2["packages/core\ndefineAction + RBAC 66 + Argon2id + Audit + Backup + MCP"]
    K3["modules/accounting + modules/inventory + modules/pos\n35 حساب + ضريبة VAT + اختبارات النواة"]
  end

  P1 --> H1
  P2 --> H1
  P3 --> H1
  P4 --> H1
  P5 --> H3
  H1 --> K2
  H3 --> K2
  H4 -.->|"يفحص وقت البناء"| L3
  K2 --> K1
  K2 --> K3
  K3 --> K1
```

---

## 2. إزاي بيشتغل الـ Plugin الواحد؟ (`Plugin Contract`)

كل ميزة أو قطاع نشاط في **NexCore** بيتعرّف بملف عقد موحّد (`NexCorePluginManifest`):
- **`id` و`version`:** مثال `nexcore.plugin.retail-pos` أو `nexcore.plugin.crm` — مرتبط مباشرة بجدول **`enabled_modules`** الموجود فعلاً في قاعدة البيانات (`core.module.toggle`).
- **`requires[]`:** اعتماديات الـ Plugin (مثلاً `NexCRM` بيعتمد على `NexCore` فقط، ومش بيكسر لو `NexKitchen` مقفول!).
- **`actions[]`:** أي أمر يضيفه الـ Plugin **لازم** يتسجل عبر **`defineAction`** فقط — فياخد أوتوماتيك:
  1. فحص صلاحيات `RBAC` (66 صلاحية + صلاحيات الـ Plugin).
  2. حماية ضد التكرار (`idempotency_key`).
  3. تسجيل إجباري في `audit_logs`.
  4. دعم وضع المسودة (`--dry-run`) بدون لمس قاعدة البيانات.
- **`uiSlots[]`:** الشاشات والأزرار اللي الـ Plugin بيحقنها في الواجهة (شاشة في القائمة الجانبية، زرار في شريط الكاشير، كارت في لوحة المالك) — وكل Slot ملفوف داخل **`React Error Boundary`**، فلو حصل أي عطل في Plugin معيّن، يظهر تنبيه صغير في الكارت بتاعه بس، **وشاشة الكاشير تفضل شغالة 100% بدون توقف!**

### مثال عملي على مرونة الـ Plugins:
- **عميل 1 (براند ملابس في القاهرة بـ 3 فروع):** نفعّل `NexCash (Retail)` + `NexStock Multi-Branch` + `NexBooks` + `NexCRM` + `NexPulse`، ونقفل `NexKitchen` ← تتحول الشاشة فوراً لشاشة باركود ومقاسات ومخازن فروع بدون أي أثر للطاولات أو المطبخ!
- **عميل 2 (كافيه ومطعم في المعادي):** نفعّل `NexCash (F&B)` + `NexKitchen` + `NexStock (Recipes)` + `NexBooks` + `NexPulse` ← تظهر فوراً خريطة الطاولات وشاشة المطبخ والبار (`KDS`) على **نفس النواة المحاسبية والمخزنية**!

---

## 3. الحماية المزدوجة ضد أخطاء الـ AI Agents (`Double Agent Guardrails`)

لأننا شغالين بفلسفة **`CLI-First` + `Agent-Native`** (وبنستخدم AI Agents في التطوير وفي مساعد المالك)، بنطبّق **طبقتين قفل**:

### 🛡️ طبقة 1: حماية وقت التشغيل (`Runtime — NexPilot Strict Universal PIN Gate`)
1. **دور `ai_agent` للقراءة فقط على مستوى النواة:** في [define-action.ts](file:///d:/Brave%20Downloads/NexCore/packages/core/src/define-action.ts)، أي محاولة كتابة من `actorType: 'ai_agent'` بتُرفض فوراً بـ `403 RBAC_DENIED`.
2. **وضع الاقتراح بموافقة لكل التعديلات (`Strict Universal PIN Gate`):**
   - سواء الطلب جاي من واجهة `NexPilot` جوه التطبيق أو من أي عميل MCP خارجي (`Claude Code` / `Antigravity` / إلخ):
   - **القراءة والتحليل فورية** (ضمن نطاق الفروع المسموح للتوكن).
   - **أي تعديل** (تحويل مخزون، تسوية جرد، تعديل سعر، إضافة عميل، تسجيل مصروف أو شراء) يُشغَّل بـ **`dryRun: true`** فقط (يتأكد إن القواعد سليمة ويعمل SQL `ROLLBACK`) ← ويتحفظ كمسودة `pending_approval`.
   - **مستحيل تتنفذ العملية لوحدها** — لازم المالك أو المدير النشط يضغط **«اعتماد وتنفيذ» + يدخل الـ `PIN`** (`Argon2id`)، فتتنفذ العملية باسم المستخدم الحقيقي (`actor_type = 'user'`) وتتسجل في `audit_logs`!

### 🛡️ طبقة 2: حماية وقت التطوير والتعديل (`Build-Time — Developer Agent Harness`)
لما نستخدم أي AI Agent عشان يبني Plugin جديد أو يعدّل شاشة لعميل:
1. **فحص حدود النواة الآلي ([lint-plugin-boundaries.mjs](file:///d:/Brave%20Downloads/NexCore/scripts/lint-plugin-boundaries.mjs)):** سكربت يفحص كود أي Plugin ويمنعه تماماً من كتابة `INSERT / UPDATE / DELETE` مباشر على الجداول الحساسة (`journal_entries`, `journal_lines`, `accounts`, `stock_movements`, `audit_logs`, `users`, `roles`, `role_permissions`) — لازم يمر عبر أوامر `defineAction` المعتمدة.
2. **ممنوع تعطيل قواعد الجودة (`noInlineConfig: true`):** ممنوع `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, `jest.mock` (مفحوصة آلياً بـ [lint-forbidden.sh](file:///d:/Brave%20Downloads/NexCore/scripts/lint-forbidden.sh)).
3. **حزام الأمان المالي والوظيفي:** أي تعديل في أي Plugin لازم ينجح قدام **`pnpm verify`** كامل (`typecheck + lint + test + build`) — لو تعديل واحد كسر قرش في الضريبة أو قيد محاسبي، البناء بيتوقف فوراً قبل ما يوصل لأي عميل!
4. **أمان قاعدة البيانات الذاتي (`16 SQLite Triggers`):** حتى لو كود جديد حاول يغلط ويمسح قيد أو يرد فيزا كاش، قاعدة البيانات نفسها بترفضه بالـ Triggers!

---

## 4. معمارية `NexPilot` المتكاملة — نمط `OpenMausBot` + MCP القياسي + `Skills` بضغطة زر ([ADR-015](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md))

الفكرة المحورية إن **NexPilot** بيشتغل بطريقتين بيكملوا بعض بأسلوب محلي آمن من غير ما العميل يكتب JSON أو يدفع اشتراك AI وسيط:

```mermaid
flowchart TD
  OwnerUI["واجهة NexPilot جوه التطبيق\n(محادثة عربية RTL + أسئلة سريعة + اعتماد PIN)"] -->|"يستدعي"| Adapter["NexPilotProviderAdapter\n(عزل متغيرات البيئة عن الأسرار)"]
  Adapter -->|"V1: Local CLI Scanner"| CLIs["الـ CLI Agents المتسطبة على الجهاز\n(Claude Code / Codex / Gemini CLI / OpenCode / Antigravity / Ollama)"]
  Adapter -.->|"ما بعد الإطلاق (Slot جاهز)"| CustomModel["النموذج الأوفلاين المخصص لـ NexCore\n(تُربط لاحقاً بدون تعديل النواة)"]

  ExtAgents["عملاء خارجيين: Claude Desktop / Antigravity / Cursor / CLI Agents"] -->|"1-Click Auto-Connect\n(Backup + SKILL.md + MCP Config)"| MCP["سيرفر MCP قياسي JSON-RPC 2.0\n(stdio + HTTP محلي)"]
  CLIs -->|"يستخدم نفس أدوات NexCore"| MCP

  MCP -->|"Token SHA-256\n(Single Branch أو All Branches)"| Scope["حارس نطاق الفروع + Read-Only RBAC"]
  Scope -->|"قراءة وتحليل"| Kernel["NexCore Kernel\n(executeRegisteredAction)"]
  Scope -->|"أي تعديل أو حركة"| Gate["Universal Dry-Run Proposal Gate\n(pending_approval)"]
  Gate -->|"موافقة + Argon2id PIN من الويب أو NexPulse"| Kernel
```

### المكونات الأربعة في السبرنت النهائي (`ADR-015`):
1. **Local CLI Agent Scanner & Embedded Chat (`نمط OpenMausBot`):**
   - يفحص النظام تلقائياً ويكشف الـ CLI Agents المتسطبة وحالتهم: ✅ **جاهز** / ⚠️ **محتاج تسجيل دخول** / ⚪ **غير متسطب**.
   - يشغّل الأدوات الموجودة باشتراك العميل الحالي في V1، مع حجز فتحة معمارية نظيفة لنفس الـ `NexPilotProviderAdapter` لاستقبال **نموذج الذكاء الاصطناعي الأوفلاين المخصص لـ NexCore** في مرحلة ما بعد الإطلاق.
2. **سيرفر `MCP` قياسي (`JSON-RPC 2.0` عبر `stdio` و HTTP):**
   - يدعم `initialize`, `tools/list`, `tools/call`, `ping`.
   - يكشف كل أدوات القراءة والتحليل + أدوات إنشاء وعرض المقترحات (`nexpilot.proposal.create`, `nexpilot.proposal.list`) مع رفض أي كتابة مباشرة على النواة.
3. **حزمة `nexcore-erp` Skills والربط التلقائي بضغطة زر (`Zero-Tech Auto-Connect`):**
   - حزمة جاهزة فيها `SKILL.md` و Playbooks لشرح نظام NexCore (تقرير المالك اليومي، نواقص الفروع وتحويلاتها، مراجعة ضريبة الـ VAT والهامش، متابعة عملاء `VIP`).
   - زرار واحد **«ربط تلقائي»** جنب كل أداة مدعومة (`Claude Code`, `Claude Desktop`, `Antigravity`, `Codex`, `Gemini CLI`, `OpenCode`, `Cursor`): ياخد **Backup** لملف الإعدادات ← يثبّت حزمة الـ Skill ← يصدر **Token خاص مقيد بنطاق الفروع** ← يسجّل سيرفر الـ MCP. وزرار **«فصل»** يلغي التوكن ويشيل الربط بنظافة.
4. **عزل الفروع وإلغاء التوكنات (`Branch-Scoped Revocable Tokens`):**
   - صاحب النشاط يقدر يربط Agent بـ **فرع المعادي فقط** أو بـ **كل الفروع**، ويقدر يوقف/يلغي توكن أي Agent لوحده في ثانية من لوحة `NexPilot`.

---

## 5. طبقة نظام التصميم الموحّدة (`NexCore Espresso-Fiori` — [ADR-016](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-016-espresso-fiori-design-system-and-ux.md)) ومعاينة القيود قبل الحفظ ([ADR-017](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-017-erpnext-inspired-erp-core-expansion.md))

لضمان إن كل الـ Plugins وكل الشاشات (`apps/web-shell`، `apps/desktop`، و`apps/owner-pwa`) تتكلم لغة بصرية واحدة أنيقة بدون تشتيت:
1. **توكنات دلالية مشتركة (`3-Tier Semantic Tokens`):** طبقة CSS Variables موحدة (`--surface-base`, `--surface-gray-1/2`, `--ink-gray-9/6/5`, `--outline-gray-1/2`) مستوحاة من **Frappe Espresso** (`#f8f8f8` Sidebar فاتح، `#171717` أزرار رئيسية فحمية، ألوان حالات باستيل فقط) مع تبديل تلقائي للوضع الليلي `[data-theme="dark"]` ومعيار تباين **WCAG 2.2 AA** من **SAP Horizon**.
2. **تبديل الكثافة حسب سياق الاستخدام (`SAP Fiori Density`):**
   - `data-density="cozy"` (`44px` touch targets) تلقائياً في `NexCash` (الكاشير) و`NexKitchen` (شاشة المطبخ) و`NexPulse` (الموبايل).
   - `data-density="compact"` (`32px` dense rows) تلقائياً في `NexBooks` و`NexStock` والمشتريات والتقارير لعرض أكبر كم بيانات بدقة ووضوح.
3. **أنماط المستندات والتنقل الاحترافية (من ERPNext Desk):**
   - **Awesome Bar (`Ctrl+K`):** بحث وانتقال وإنشاء سريع من أي شاشة.
   - **Document Object View:** شريط **`Connections`** أعلى المستند يربطه مباشرة بالقيد المحاسبي وحركة المخزن والدفعات + **`Activity Timeline`** في أسفله مستمد من `audit_logs`.
   - **Dry-Run Ledger & Stock Preview:** زر «معاينة القيد وحركة المخزن» يشغّل `executeRegisteredAction(..., { dryRun: true })` ليعرض أثر القيد المحاسبي والمخزني للمستخدم **قبل** الترحيل الفعلي.
4. **عزل واجهات الـ Plugins (`Live UI Slots + ErrorBoundary`):** كل Plugin يسجّل شاشاته وكروته عبر `PluginRegistry.uiSlots` وتُلف كل فتحة داخل `React ErrorBoundary` مستقل بحيث لا يؤثر عطل أي Plugin على شاشة الكاشير.
