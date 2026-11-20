# معمارية النواة المحمية + نظام الـ Plugin Harness وأمان الـ AI Agents

> **الفلسفة الهندسية:**  
> عايزين **NexCore** يبقى مرن لدرجة إننا نقدر نضيف أو نعدّل أو نقفل أي ميزة لكل عميل كـ **Plugin** (بفكرة الـ `Harness`)، وفي **نفس الوقت** نمنع أي خطأ بشري أو أي **AI Agent** من إنه يكسر الحسابات أو المخازن أو يبوّظ الأبلكيشن.

---

## 1. فصل الطبقات الثلاث (`Kernel → Harness → Plugins`)

```mermaid
flowchart TD
  subgraph L3["الطبقة 3: الـ Plugins القابلة للتبديل والتخصيص (Safe Sandbox)"]
    P1["NexCash Plugin\n(Retail Mode / F&B Mode)"]
    P2["NexStock Plugin\n(Multi-Branch Matrix & Transfers)"]
    P3["NexCRM Plugin\n(Customer History, VIP, WhatsApp)"]
    P4["NexKitchen Plugin\n(KDS, Tables, Delivery COD)"]
    P5["NexPulse & NexPilot\n(Owner PWA & AI Proposals)"]
  end

  subgraph L2["الطبقة 2: بوابة الـ Plugin Harness (packages/plugin-harness)"]
    H1["Plugin Registry & Manifests\nمرتبطة بجدول enabled_modules"]
    H2["UI Plugin Slots + Error Boundaries\nلو Plugin وقع الكاشير يكمل شغل عادي"]
    H3["Dry-Run Proposal Gate\nمسودات AI لا تُنفّذ إلا بـ PIN المالك"]
    H4["Static Boundary Guard\nيمنع أي SQL مباشر على جداول النواة"]
  end

  subgraph L1["الطبقة 1: النواة المالية المحمية (Protected Kernel — خط أحمر)"]
    K1["packages/database\n61 جدول + 16 Trigger + WAL + FK ON"]
    K2["packages/core\ndefineAction + RBAC 66 + Argon2id + Audit + Backup"]
    K3["modules/accounting + modules/inventory + modules/pos\n35 حساب + ضريبة VAT + 35 اختبار أساسي"]
  end

  P1 --> H1
  P2 --> H1
  P3 --> H1
  P4 --> H1
  P5 --> H3
  H1 --> K2
  H3 --> K2
  H4 -.->|يفحص وقت البناء| L3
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

### 🛡️ طبقة 1: حماية وقت التشغيل للمالك والموظفين (`Runtime — NexPilot`)
1. **دور `ai_agent` للقراءة فقط على مستوى النواة:** في [packages/core/src/define-action.ts](file:///d:/Brave%20Downloads/NexCore/packages/core/src/define-action.ts)، أي محاولة كتابة من `actorType: 'ai_agent'` بترفض فوراً بـ `RBAC_DENIED` وتوكنات `mcp_tokens` قابلة للإلغاء فوراً.
2. **وضع الاقتراح بموافقة (`Dry-Run Proposal Mode`):**
   - لو المالك سأل **NexPilot**: *«فرع مدينة نصر ناقص فيه تيشيرت أسود مقاس L، جهّزلي تحويل 10 قطع من المخزن الرئيسي»*
   - الـ Agent يشغّل الأمر بـ **`--dry-run`** فقط → يطلع **كارت مسودة واضحة** (مين المرسِل، مين المستقبِل، كام قطعة، الأثر المتوقع).
   - **مستحيل تتنفذ العملية لوحدها** — لازم المالك أو المدير يضغط **«اعتماد وتنفيذ» + يدخل الـ `PIN`**، فتتنفذ العملية باسم المستخدم الحقيقي (`actor_type = 'user'`) وتتسجل في `audit_logs`!

### 🛡️ طبقة 2: حماية وقت التطوير والتعديل (`Build-Time — Developer Agent Harness`)
لما نستخدم أي AI Agent عشان يبني Plugin جديد أو يعدّل شاشة لعميل:
1. **فحص حدود النواة الآلي (`scripts/lint-plugin-boundaries.mjs` — في المحطة 1):** سكربت يفحص كود أي Plugin ويمنعه تماماً من كتابة `INSERT / UPDATE / DELETE` مباشر على الجداول الحساسة (`journal_entries`, `journal_lines`, `accounts`, `stock_movements`, `audit_logs`, `users`, `roles`, `role_permissions`) — لازم يمر عبر أوامر `defineAction` المعتمدة.
2. **ممنوع تعطيل قواعد الجودة (`noInlineConfig: true`):** ممنوع `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, `jest.mock` (مفحوصة آلياً بـ `scripts/lint-forbidden.sh`).
3. **حزام الأمان المالي (35+ اختبار نواة):** أي تعديل في أي Plugin لازم ينجح قدام **`pnpm verify`** كامل (كل اختبارات المحاسبة والضرائب والـ Triggers والمخزون والـ POS والمزامنة) — لو تعديل واحد كسر قرش في الضريبة أو كسر قيد محاسبي، البناء بيتوقف فوراً قبل ما يوصل لأي عميل!
4. **أمان قاعدة البيانات الذاتي (`16 SQLite Triggers`):** حتى لو كود جديد حاول يغلط ويمسح قيد أو يرد فيزا كاش، قاعدة البيانات نفسها بترفضه بالـ Triggers!
