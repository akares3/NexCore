# NexCore ERP — الحالة الحية ونقطة الانطلاق الفورية (`PROJECT_STATUS`)

> **أي AI Agent يفتح هذا المشروع من محادثة فاضية: اقرأ هذا الملف أولاً.**  
> تاريخ التحديث: `2026-11-22` · المطور: **NexSolutions** · المالك/المؤسس: **غير مبرمج (يُخاطَب بالعربية المصرية البسيطة "من القشرة" وفق [AGENTS.md](./AGENTS.md))**

---

## 1. أين نقف الآن بالضبط؟ (`Current Verified Snapshot`)

- **آخر مرحلة موقّعة ومختومة رسمياً:** **`phase-7-accepted`** (التاجات المختومة والمتسلسلة: `phase-0-accepted` → `phase-7-accepted`).
- **آخر كوميت ممهور للمرحلة 7:** `8c0cb83` (تقرير المراجع المستقل + توقيع `antigravity-reviewer` على `signoff.json`).
- **المرحلة الحالية النشطة التالية:** **`Phase 8` — حزمة التصميم والواجهة الموحدة `packages/ui` (`NexCore Espresso-Fiori`) + تحديث `NexCRM` الخفيف (`Twenty` Smart Filters & Timeline)**، تليها `Phase 9 → Phase 12`.
- **قاعدة الحماية المطلقة:** المراحل المختومة **`Phase 0 → Phase 7`** محمية ولا يجوز تعديل كودها أو توقيعاتها؛ أي توسعة مستقبلية للجداول في `Phase 12` (`v2.6`) تكون بترقيات إضافية أمامية فقط (`Forward-Only Additive Migrations`) بدون المساس بـ **61 جدول** و**16 Trigger**.

---

## 2. ماذا يعمل فعلياً في السيستم اليوم؟ (`Verified Capabilities through Phase 7`)

| الوحدة / المنتج | الحالة اليوم | ما تم إغلاقه وتثبيته بالفعل |
| :--- | :---: | :--- |
| **NexCore Kernel** (`packages/database`, `packages/core`) | ✅ موقّع (`Phase 0–3, 7`) | **61 جدول SQLite (WAL)** + **16 Trigger** تمنع مسح أو تعديل القيود والحركات + **35 حساب محاسبي** + **7 أدوار / 66 صلاحية** + `Argon2id` PIN + قفل تدريجي `5/10/15` + نسخ احتياطي مشفّر `AES-256-GCM` + `defineAction`. |
| **NexBooks** (`modules/accounting`) | ✅ موقّع (`Phase 3, 7`) | قيود مزدوجة تلقائية بالقرش (`piasters`)، ضريبة `VAT` الـ 5 خطوات، مصروفات بحد للدرج، تقفيل شهر، وتصدير **`XLSX` و`CSV`** أوفلاين بالكامل. |
| **NexStock** (`modules/inventory`) | ✅ موقّع (`Phase 2, 7`) | تعدد فروع ومخازن، باركود ومقاسات وألوان (`SKU-per-Variant`)، وصفات بالملي-قرش، مشتريات وسداد ذرّي مع ضريبة المدخلات في نفس معاملة الـ GL، وتحويلات بين الفروع بخطوتين مع قيد هالك تلقائي عند العجز. |
| **NexCash & NexKitchen** (`modules/pos`) | ✅ موقّع (`Phase 4, 7`) | كاشير سريع، تعدد دفع (كاش/كارت/محفظة/إنستاباي/طيار COD)، مرتجع بنفس وسيلة الدفع الأصلية، **تقفيل أعمى (`Blind Close`)**، حماية تعديل السعر والبيع تحت التكلفة للوصفات والتجزئة بـ **PIN المدير/المالك الفعلي**، وخدمة صالة `12%` + `KDS`. |
| **NexCRM** (`packages/plugin-harness`) | ✅ موقّع (`Phase 7`) | بحث سريع بالاسم أو بآخر 4 أرقام موبايل (HMAC مخصص لكل داتابيز)، تصنيف `VIP` موحّد (`>= 2,000` جنيه أو `>= 5` طلبات)، نقاط ولاء، ورابط `WhatsApp`. *(التحسين القادم في `Phase 8`: فلاتر ذكية وخط زمني بسيط مستوحى من `Twenty`).* |
| **Plugin Runtime & Harness** (`packages/plugin-harness`) | ✅ موقّع (`Phase 7`) | محرك **`Everything-is-a-Plugin`** (`deepseek-harness` MIT): تفعيل وتعطيل الإضافات، `effect()` للتنظيف التلقائي، `CapabilitySeams`، حارس حدود SQL الآلي `lint-plugin-boundaries.mjs`، و`React ErrorBoundary` للشاشات. |
| **Web Shell & Security** (`apps/web-shell`) | ✅ موقّع (`Phase 7`) | 12 شاشة عربية RTL أوفلاين (`React + Vite`) على شبكة المحل `0.0.0.0` بجلسات **`HttpOnly`**، عزل تام من تزوير `actor_id` أو `approved_by`، حفظ وضع **الشركة الفاضية (`Day-1 Blank Company`)** بعد الريستارت، و`Owner-PIN Reset`. |
| **NexPulse & Sync** (`packages/sync-engine`, `apps/owner-pwa`) | ✅ موقّع (`Phase 6`) | مزامنة سحابية بـ `idempotency_key` (`0` تكرار) ولوحة مالك بمطابقة **`0 قرش فرق`**. *(الاستضافة الحية `/pulse` وأيقونات PWA في `Phase 10`).* |
| **NexPilot AI** (`packages/plugin-harness` / مستقبلاً `packages/nexpilot`) | 🟡 جسر مبدئي | بوابة مقترحات `Dry-Run + PIN Gate` (لا ينفذ AI أي كتابة من غير موافقة بالـ PIN). *(المحرك الكامل بـ `t3code` + `codegraph MCP` + `ponytail Skills` في `Phase 9`).* |

---

## 3. خريطة التطوير القادمة (`Phase 8 → Phase 12` — صفر إعادة شغل)

1. **`Phase 8` — حزمة التصميم الموحدة `packages/ui` (`Espresso-Fiori`) + واجهة `NexCRM` المبسطة (`Twenty`-inspired):**
   - هوية هادئة وموحدة للـ 3 تطبيقات + وضع ليلي تلقائي + كثافة `Cozy`/`Compact` + `Ctrl+K` Awesome Bar + `URL Routing` + شاشة مستند بـ `Connections & Timeline` + فلاتر عملاء ذكية وكارت Timeline خفيف (بدون تعقيد B2B Deals/Pipelines).
2. **`Phase 9` — `NexPilot` المتكامل (`ADR-015`):**
   - كشف وتشغيل أدوات CLI على جهاز العميل (`t3code` MIT) + سيرفر MCP قياسي `JSON-RPC 2.0` (`codegraph` MIT) + ربط بضغطة زر مع حزمة `Skills` (`ponytail` MIT) + `Strict Universal PIN Gate`.
3. **`Phase 10` — قدرات وتقارير `ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore` (`ADR-017`):**
   - إظهار شاشات الوصفات والطاولات وعهدة الطيارين والقيود اليدوية، `Ledger Preview` قبل الحفظ، تقارير `Balance Sheet` / `GL Detail` / `AR-AP Aging` / `Gross Profit` / `Stock-vs-GL Parity`، وتفعيل `/pulse` وفحص/استرجاع الباك أب.
4. **`Phase 11` — تطبيق Windows دبل كليك + الطابعة الحرارية + `Supabase` (`ADR-014`):**
   - غلاف `Electron` إنتاجي لـ Windows + طباعة حرارية `TCP 9100` و`USB Windows Spooler` + إعدادات `Supabase` الإنتاجية.
5. **`Phase 12` — ما بعد الإطلاق (`v2.6 Layer B` + تنقيح الداخليات + `minimind`):**
   - مراجعة وتصليح داخليات السيستم وملاحظات المؤسس، ترقية النواة الإضافية (`Draft/Submit`, `PO/GRN`, `FEFO`, `Coupons`, `Light HR`, `ETA`), وتدريب/ربط النموذج الأوفلاين بمرجع `minimind`.

---

## 4. ترتيب القراءة لأي محادثة AI جديدة (`Cold-Start Protocol`)

عند فتح شات جديد في هذا المجلد، التزم بالترتيب التالي قبل اقتراح أي تعديل:
1. [`AGENTS.md`](./AGENTS.md) — الدستور الأعلى (قاعدة مخاطبة المؤسس بالمصري، القيود المعمارية، وحوكمة Swarm).
2. `PROJECT_STATUS.md` *(هذا الملف)* — الوضع الحالي والتاجات المختومة.
3. [`openspec/config.yaml`](./openspec/config.yaml) و[`openspec/specs/`](./openspec/specs) — المواصفات الحية للمنتج (`Spec-Driven Development`).
4. [`docs/PROCESS.md`](./docs/PROCESS.md) — دورة التخطيط ← البناء ← المراجعة المستقلة ← الختم التشفيري داخل **Antigravity Swarm** (`Neon + Hydrogen` فقط).
5. [`docs/00-INDEX.md`](./docs/00-INDEX.md) و[`docs/nexcore-map.html`](./docs/nexcore-map.html) — الفهرس والخريطة المعرفية البصرية الأوفلاين.

---

## 5. خريطة المجلدات (`Repository Map`)

```text
NexCore/
├── AGENTS.md                  ← الدستور الأعلى وقواعد التواصل مع المؤسس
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
