# NexCore ERP — الحالة الحية ونقطة الانطلاق الفورية (`PROJECT_STATUS`)

> **أي AI Agent يفتح هذا المشروع من محادثة فاضية: اقرأ هذا الملف أولاً.**  
> تاريخ التحديث: `2026-11-24` · المطور: **NexSolutions** · المالك/المؤسس: **غير مبرمج (يُخاطَب بالعربية المصرية البسيطة "من القشرة" وفق [AGENTS.md](./AGENTS.md))**

---

## 1. أين نقف الآن بالضبط؟ (`Current Verified Snapshot`)

- **آخر مرحلة موقّعة ومختومة رسمياً:** **`phase-8-accepted`** (التاجات المختومة والمتسلسلة: `phase-0-accepted` → `phase-8-accepted`).
- **آخر كوميت ممهور للمرحلة 8:** `88c6dfa` (تقرير المراجع المستقل + توقيع `antigravity-reviewer` على `signoff.json`).
- **حالة المرحلة الحالية (`Phase 9`):** **مكتملة التنفيذ (`WP 9.1 → WP 9.6`) ومجتازة بوابة القبول `acceptance/phase-9/run` (`P9-T01..P9-T08`) وفي انتظار المراجع المستقل للتوقيع الرسمي (`phase-9-accepted`)** — وتشمل نظام تشغيل البيزنس `NexCore Business OS` (`OS Launcher` + متجر الإضافات + قفل المطور `Developer PIN` + مدير الإضافات الدائم بنمط `deepseek-harness` + فك ربط `NexCRM` عن الكاشير) + محرك `NexPilot` (`t3code` + `codegraph` MCP + `ponytail` Skills + استوديو توليد الإضافات للمطور [`ADR-020`](./docs/adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md))، وتليها `Phase 10 → Phase 12`.
- **قاعدة الحماية المطلقة:** المراحل المختومة **`Phase 0 → Phase 8`** محمية ولا يجوز تعديل كودها أو توقيعاتها؛ أي توسعة مستقبلية للجداول في `Phase 12` (`v2.6`) تكون بترقيات إضافية أمامية فقط (`Forward-Only Additive Migrations`) بدون المساس بـ **61 جدول** و**16 Trigger**.

---

## 2. ماذا يعمل فعلياً في السيستم اليوم؟ (`Verified Capabilities through Phase 8`)

| الوحدة / المنتج | الحالة اليوم | ما تم إغلاقه وتثبيته بالفعل |
| :--- | :---: | :--- |
| **NexCore Kernel** (`packages/database`, `packages/core`) | ✅ موقّع (`Phase 0–3, 7`) | **61 جدول SQLite (WAL)** + **16 Trigger** تمنع مسح أو تعديل القيود والحركات + **35 حساب محاسبي** + **7 أدوار / 66 صلاحية** + `Argon2id` PIN + قفل تدريجي `5/10/15` + نسخ احتياطي مشفّر `AES-256-GCM` + `defineAction`. |
| **Espresso-Fiori UI Kit** (`packages/ui`) | ✅ موقّع (`Phase 8`) | نظام تصميم موحد بهوية **Espresso-Fiori** (فاتح هادئ + وضع ليلي تلقائي WCAG 2.2 AA + خط عربي Cairo أوفلاين + تبديل كثافة Cozy للمس و Compact للإدارة) + جدول `DataTable` و `FilterBar` موحد + شريط بحث شامل `AwesomeBar` (Ctrl+K) + شجرة مستندات وخط زمني `ConnectionsBar` & `ActivityTimeline` + اختصارات كاشير `F2/F4/F9/Esc` مع ركن السلات محلياً. |
| **NexBooks** (`modules/accounting`) | ✅ موقّع (`Phase 3, 7`) | قيود مزدوجة تلقائية بالقرش (`piasters`)، ضريبة `VAT` الـ 5 خطوات، مصروفات بحد للدرج، تقفيل شهر، وتصدير **`XLSX` و`CSV`** أوفلاين بالكامل. |
| **NexStock** (`modules/inventory`) | ✅ موقّع (`Phase 2, 7`) | تعدد فروع ومخازن، باركود ومقاسات وألوان (`SKU-per-Variant`)، وصفات بالملي-قرش، مشتريات وسداد ذرّي مع ضريبة المدخلات في نفس معاملة الـ GL، وتحويلات بين الفروع بخطوتين مع قيد هالك تلقائي عند العجز. |
| **NexCash & NexKitchen** (`modules/pos`) | ✅ موقّع (`Phase 4, 7, 8`) | كاشير سريع بالكيبورد واللمس، تعدد دفع (كاش/كارت/محفظة/إنستاباي/طيار COD)، مرتجع بنفس وسيلة الدفع الأصلية، **تقفيل أعمى (`Blind Close`)**، حماية تعديل السعر والبيع تحت التكلفة للوصفات والتجزئة بـ **PIN المدير/المالك الفعلي**، خدمة صالة `12%` + `KDS`. |
| **NexCRM** (`packages/plugin-harness`, `apps/web-shell`) | ✅ موقّع (`Phase 7, 8`) | بحث سريع بالاسم أو بآخر 4 أرقام موبايل (HMAC مخصص لكل داتابيز)، تصنيف `VIP` موحّد (`>= 2,000` جنيه أو `>= 5` طلبات)، نقاط ولاء، فلاتر سريعة بنقرة واحدة (الكل / VIP / غايبين > 30 يوم / آجل)، حساب مديونية مجمع في استعلام واحد، ودرج جانبي بخط زمني لمشتريات العميل ونقاطه ورابط واتساب فوري. |
| **Plugin Runtime & OS Launcher** (`packages/plugin-harness`, `apps/web-shell`) | 🟢 منفّذ (`Phase 9`, بانتظار المراجعة) | محرك **`Everything-is-a-Plugin`** الدائم على القرص (`Install/Undo/Restore` عبر `.removed/` + مخزن `store.json` معزول) + **شاشة `OS App Launcher`** + **متجر الإضافات** (مع `NexCustody` / `NexContracting` / `NexFurniture` قريباً) + **قفل المطور `Developer PIN`** المنفصل + **`Schema-Driven UI`** و**الجسر المالي الموحد** `accounting.journal.postFromPlugin`. |
| **Web Shell & Security** (`apps/web-shell`) | ✅ موقّع (`Phase 7, 8`) | 12+ شاشة عربية RTL أوفلاين (`React + Vite`) بتوجيه عناوين URL وروابط عميقة (`/`, `/plugins`, `/plugin/:id`, `/pilot`)، جلسات **`HttpOnly`**، عزل تام من تزوير `actor_id` أو `approved_by`، حجب قيود اليومية عن الكاشير، بقاء **الشركة الفاضية (`Day-1 Blank Company`)**، واختفاء تام لأي إضافة معطّلة. |
| **NexPulse & Sync** (`packages/sync-engine`, `apps/owner-pwa`) | ✅ موقّع (`Phase 6, 8`) | مزامنة سحابية بـ `idempotency_key` (`0` تكرار) ولوحة مالك بمطابقة **`0 قرش فرق`** مع مظهر Espresso-Fiori موحد. *(الاستضافة الحية `/pulse` وأيقونات PWA في `Phase 10`).* |
| **NexPilot AI & Creator Studio** (`packages/nexpilot`, `packages/core`) | 🟢 منفّذ (`Phase 9`, بانتظار المراجعة) | ماسح أدوات CLI المحلي الآمن على Windows (`claude`, `codex`, `gemini`, `opencode`, `agy`, `ollama`) + سيرفر MCP قياسي `JSON-RPC 2.0` (`stdio` و`/mcp`) بتوكنات مقيدة بالفرع + **ربط وفصل بضغطة زر** (`nexcore-erp` Skills + `.bak` backups) + حظر كتابة AI بـ `403` + بوابة `Dry-Run + Owner PIN` + **استوديو المطور** المقفول بـ `Developer PIN` وفحص الحدود `scanPluginDirectory`. |

---

## 3. خريطة التطوير القادمة (`Phase 9 → Phase 12` — صفر إعادة شغل)

1. **`Phase 8` — حزمة التصميم الموحدة `packages/ui` (`Espresso-Fiori`) + واجهة `NexCRM` المبسطة (`Twenty`-inspired):**
   - ✅ **تم إغلاقها وتوقيعها رسمياً (`phase-8-accepted`):** هوية هادئة وموحدة للـ 3 تطبيقات + وضع ليلي تلقائي WCAG 2.2 AA + كثافة `Cozy`/`Compact` + `Ctrl+K` Awesome Bar + `URL Routing` + شاشة مستند بـ `Connections & Timeline` + اختصارات الكاشير `F2/F4/F9/Esc` + فلاتر عملاء ذكية وكارت Timeline خفيف (بدون تعقيد B2B Deals/Pipelines).
2. **`Phase 9` (مكتملة التنفيذ `WP 9.1 → WP 9.6` — في انتظار المراجع المستقل) — `NexCore Business OS` + `NexPilot` ([`ADR-015`](./docs/adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md), [`ADR-020`](./docs/adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md)):**
   - ✅ تحويل الواجهة إلى شاشة `NexCore` الرئيسية (`OS App Launcher`) + متجر وكتالوج الإضافات + قفل المطور `Developer PIN` (القابل للترقية) + فك ربط `NexCRM` عن الكاشير + مدير الإضافات الدائم بنمط `deepseek-harness` مع الجسر المالي الموحد + كشف وتشغيل أدوات CLI على جهاز العميل (`t3code` MIT) + سيرفر MCP قياسي `JSON-RPC 2.0` (`codegraph` MIT) + ربط بضغطة زر مع حزمة `Skills` (`ponytail` MIT) + `Strict Universal PIN Gate` + استوديو المطور الهجين لتوليد الإضافات (`Creator Action Card`) + خريطة [`phase-9.html`](./docs/diagrams/phase-9.html) وبوابة [`acceptance/phase-9/run`](./acceptance/phase-9/run).
3. **`Phase 10` — قدرات وتقارير `ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore` (`ADR-017`):**
   - إظهار شاشات الوصفات والطاولات وعهدة الطيارين والقيود اليدوية، `Ledger Preview` قبل الحفظ، تقارير `Balance Sheet` / `GL Detail` / `AR-AP Aging` / `Gross Profit` / `Stock-vs-GL Parity`، وتفعيل `/pulse` وفحص/استرجاع الباك أب.
4. **`Phase 11` — تطبيق Windows دبل كليك + الطابعة الحرارية + `Supabase` (`ADR-014`):**
   - غلاف `Electron` إنتاجي لـ Windows + طباعة حرارية `TCP 9100` و`USB Windows Spooler` + إعدادات `Supabase` الإنتاجية.
5. **`Phase 12` — ما بعد الإطلاق (الإضافات القطاعية + ترقية الترخيص + `v2.6 Layer B` + `minimind`):**
   - بناء أول الإضافات القطاعية الكاملة (`NexCustody` للعهد والخزائن بمرجعية `D:\Brave Downloads\TheBridgeACC`، `NexContracting` للمقاولات، `NexFurniture` للموبيليا)، ترقية بوابة المطور إلى التشفير المرتبط ببصمة الجهاز والتفعيل عن بُعد، مراجعة وتصليح داخليات السيستم وملاحظات المؤسس، ترقية النواة الإضافية (`Draft/Submit`, `PO/GRN`, `FEFO`, `Coupons`, `Light HR`, `ETA`), وتدريب/ربط النموذج الأوفلاين بمرجع `minimind`.

---

## 4. ترتيب القراءة لأي محادثة AI جديدة (`Cold-Start Protocol`)

عند فتح شات جديد في هذا المجلد، التزم بالترتيب التالي قبل اقتراح أي تعديل:
1. [`OWNER_VISION.md`](./OWNER_VISION.md) — البوصلة الحية لرؤية المؤسس (`NexCore Business OS`) وقواعد عدم الانحراف وتحديث سجل الرؤية.
2. [`AGENTS.md`](./AGENTS.md) — الدستور الأعلى (قاعدة مخاطبة المؤسس بالمصري، القيود المعمارية، وحوكمة Swarm).
3. `PROJECT_STATUS.md` *(هذا الملف)* — الوضع الحالي والتاجات المختومة.
4. [`openspec/config.yaml`](./openspec/config.yaml) و[`openspec/specs/`](./openspec/specs) — المواصفات الحية للمنتج (`Spec-Driven Development`).
5. [`docs/PROCESS.md`](./docs/PROCESS.md) — دورة التخطيط ← البناء ← المراجعة المستقلة ← الختم التشفيري داخل **Antigravity Swarm** (`Neon + Hydrogen` فقط).
6. [`docs/00-INDEX.md`](./docs/00-INDEX.md) و[`docs/nexcore-map.html`](./docs/nexcore-map.html) — الفهرس والخريطة المعرفية البصرية الأوفلاين.

---

## 5. خريطة المجلدات (`Repository Map`)

```text
NexCore/
├── OWNER_VISION.md            ← البوصلة الحية لرؤية المؤسس (Business OS + سجل التغييرات)
├── AGENTS.md                  ← الدستور الأعلى وقواعد التواصل مع المؤسس
├── README.md                  ← بوابة سريعة وأوامر أساسية (بما فيها docs:sync / docs:check)
├── PROJECT_STATUS.md          ← نقطة الدخول الفورية وحالة المشروع الحالية
├── THIRD_PARTY_NOTICES.md     ← التوثيق القانوني لتراخيص MIT / Apache-2.0 / GPLv3 / AGPLv3
├── nexcore_master_plan_v2.5.md ← المرجع الأساسي للـ 61 جدول و16 Trigger
├── feature_list.json          ← سجل اختبارات القبول الرسمية (Phase 0 .. Phase N)
├── openspec/                  ← المواصفات الحية ومقترحات المراحل (نظام OpenSpec MIT)
│   ├── config.yaml            ← قواعد المواصفات والبيئة (Windows + Non-Coder Arabic)
│   ├── specs/                 ← المواصفات الفعلية المعتمدة لكل وحدة
│   └── changes/               ← مقترحات المراحل الجديدة (+ archive/ للمراحل المختومة)
├── packages/                  ← النواة: database, core, sync-engine, plugin-harness (+ ui P8, nexpilot P9)
├── modules/                   ← موديولات الدومين: inventory, accounting, pos
├── apps/                      ← التطبيقات: web-shell, owner-pwa, desktop
├── scripts/                   ← الحماية والتوقيع وفحوصات الحدود (sign-phase, verify-signoff, lints)
├── acceptance/                ← بوابات القبول الرسمية phase-0 .. phase-N/run
└── docs/                      ← التوثيق والخرائط المعمارية وتقارير المراجعة
    ├── nexcore-map.html       ← الخريطة المعرفية التفاعلية للمؤسس (أوفلاين 100%)
    ├── understand/            ← بيانات الرسم المعرفي knowledge-graph.json
    ├── PROCESS.md             ← دستور Antigravity Swarm + OpenSpec + QA Checklist
    ├── 00-INDEX.md .. 06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md
    ├── pitch-deck.html        ← العرض التجاري التفاعلي القابل للطباعة PDF
    ├── adr/                   ← سجلات القرارات المعمارية (ADR-001..018+)
    ├── diagrams/              ← الرسومات المعمارية لكل مرحلة (mmd + html)
    ├── phases/                ← خطط التنفيذ المرقمة
    └── reviews/               ← تقارير المراجع المستقل (phase-7-review.md ...)
```
