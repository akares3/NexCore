# خطة المرحلة 7 (`Phase 7`) — التأمين الشامل، التطابق المالي، و`Everything-is-a-Plugin` Runtime

- **المرجع الأساسي:** `phase-6-accepted` (`a19740d`) حتى `HEAD`
- **تاريخ الاعتماد:** 2026-11-22
- **المرجع المعماري:** `ERPNext` (`auth.py` + `Stock-vs-GL Parity`), `deepseek-harness` (MIT — `Cordis` reversible plugin runtime), `Claude-BugHunter` (Security Checklist)

---

## 1. أهداف المرحلة 7
تجميع وتحصين كافة المزايا المبنية بعد `phase-6-accepted` (`Plugin Harness` + تحويلات الفروع + `NexCRM` + واجهة `apps/web-shell` الـ 12 شاشة + وضع `Day-1 Blank Company`)، وإغلاق جميع الثغرات الأمنية (`P0`) والأخطاء الحسابية والذرّية (`P1`) والمعمارية المرصودة في المراجعة المبدئية، ثم اعتمادها عبر بوابة القبول الرسمية **`phase-7-accepted`**.

## 2. نطاق التسليم والمقارنة بـ `ERPNext`

### أ) الأمان والجلسات الصارمة (`apps/web-shell`)
1. **جلسات `HttpOnly` موثّقة على السيرفر (`session-store.ts` + `server.ts`):**
   - `POST /api/auth/login` يُصدر `Cookie: nexcore_sid=...; HttpOnly; SameSite=Lax; Path=/`.
   - `GET /api/auth/me` و `POST /api/auth/logout` لإدارة الجلسة، وتبقى `GET /api/health` و`GET /api/auth/users` (أدنى حقول عرض فقط بدون hashes/PII) متاحة قبل الدخول.
   - رفض كل مسار `/api/*` آخر بـ `401` بدون جلسة صالحة؛ ومنع استخدام `body.actor_id` أو الافتراضي `user_owner_default` نهائياً.
   - تقييد الصلاحيات بالأدوار (`RBAC`): المحاسبة والمشتريات والنسخ الاحتياطي وتعديل الكتالوج للمخولين فقط؛ إخفاء أرقام `expected_*` و`variance_*` من `/api/shifts` أمام `cashier` حمايةً للتقفيل الأعمى (`Blind Close`)؛ قصر `POST /api/system/reset` على `owner` فقط + تحقق طازج بـ `Argon2id PIN` + إبطال كل الجلسات (وإزالة auto-login في `App.tsx`).
   - الحفاظ على `0.0.0.0` لتشغيل شبكة المحل المحلية بأمان تام.
   - حد `1MB` للـ JSON body (`413`)، تعقيم `Content-Disposition`، وحماية Rate Limit + `core.auth.verifyPin` على تسجيل الدخول بالـ PIN فقط لمنع تخطي القفل التدريجي 5/10/15.

### ب) الإصلاحات الحسابية والذرّية (`Stock-vs-GL Parity` أسوةً بـ `ERPNext`)
1. **`overrideItemPrice` (`modules/pos/src/actions/retail-actions.ts`):**
   - إصلاح الضرب المضاعف لـ `modifiers_total_piasters` (مضروبة بالفعل في `quantity`).
   - مقارنة صافي سعر الوحدة قبل الضريبة مع `unitCostPiasters` في فحص البيع تحت التكلفة.
2. **خصم الوصفات تحت التكلفة (`modules/pos/src/actions/order-actions.ts`):**
   - استخدام `oi.line_food_cost_milli_piasters` لأصناف الوصفات بدلاً من `i.avg_cost_milli_piasters = 0`.
3. **عجز التحويل بين الفروع (`modules/inventory/src/actions/transfer-actions.ts`):**
   - رفض أي `item_id` غير موجود بالتحويل (`UNKNOWN_TRANSFER_ITEM`) وتجميع الأسطر المكررة.
   - ترحيل قيد هالك متوازن (`DR inventory_waste_adjustment / CR inventory_asset`) داخل نفس معاملة الاستلام الذرّية عند وجود عجز قيمته `> 0`.
4. **أوامر `defineAction` ذرّية للكتالوج والفروع والمشتريات (`modules/inventory`):**
   - استبدال كل كتابة SQL مباشرة في `server.ts` (`/api/branches/setup`, `/api/warehouses`, `/api/categories`, `/api/items/create`, `PUT /api/items/:id`, `/api/purchases/record`, `/api/purchases/settle`) بأوامر `defineAction` مسجّلة في `audit_logs`، مع ترحيل قيد المشتريات والسداد في **نفس المعاملة الذرّية** (`journal_entry_id` موثّق + تراجع كامل لو الفترة مقفولة).
5. **ثبات بيانات البدء من الصفر `Day-1 Blank Company` (`demo-seed.ts`):**
   - عدم استبدال قاعدة بيانات بوضع `'fresh'` عند إعادة تشغيل `cli-start.ts`.
6. **توحيد `NexCRM` والمزامنة (`nexcrm-plugin.ts`, `stock-sync.ts`, `PosPage.tsx`):**
   - توحيد شروط الـ `VIP` (`>= 200,000` قرش أو `>= 5` طلبات) + مشتقات HMAC خاصة بالقاعدة.
   - شمول كل حقول الصنف والمخزن (عبر SHA-256) في مفتاح المزامنة.
   - تضمين 12% خدمة الصالة في إجمالي سلة `PosPage` لطلبات الصالة + دعم رفض المقترحات وتوحيد أسماء حقولها في `SettingsPage` و`proposal-gate.ts`.

### ج) معمارية `Everything-is-a-Plugin` (`deepseek-harness` Pattern) والحدود
1. `packages/plugin-harness/src/plugin-runtime.ts`: `NexCorePluginRuntime` (`provide/get`, `inject` dependency graph, `effect()` reversible disposers, `emit/waterfall/bail` hooks, `CapabilitySeams`).
2. `plugin-registry.ts`: منع تعطيل أي Plugin يعتمد عليه Plugin مفعّل، وتدقيق كل عمليات التشغيل/التعطيل عبر `defineAction`.
3. `boundary-guard.ts` + `scripts/lint-plugin-boundaries.mjs`: فحص SQL متعدد السطور مع تجاهل التعليقات ودمجه في `package.json`.
4. `PluginErrorBoundary.tsx` + `Layout.tsx`: عزل كل فتحة Plugin بـ React `ErrorBoundary` وتشغيل `bootstrap.ui_slots` فعلياً.

---

## 3. اختبارات القبول المطلوبة (`feature_list.json` — Phase 7)

| Test ID | الوصف والتحقق المطلوب |
| :--- | :--- |
| **`P7-T01`** | `Everything-is-a-Plugin` Runtime (`effect()` disposers, `inject` order, `emit/waterfall/bail` hooks, `CapabilitySeam`, reverse-dependency disable block), multiline `boundary-guard` + `lint-plugin-boundaries.mjs`, and RBAC/PIN-gated `Dry-Run Proposal Gate` (approve + audited reject). |
| **`P7-T02`** | 2-step multi-branch transfer with transit shortage atomically posting balanced shrinkage GL (`DR inventory_waste_adjustment / CR inventory_asset`), rejecting unknown items, and fresh catalog stock-sync idempotency digests. |
| **`P7-T03`** | Retail price lock, modifier single-multiplication math (`qty > 1` with modifiers), ex-VAT & recipe-item below-cost discount/price guards, and unified `NexCRM` VIP thresholds & DB-scoped phone HMAC. |
| **`P7-T04`** | Web-Shell `HttpOnly` session auth (`401` unauthenticated, Cashier `403` RBAC + Blind Close expected/variance masking, Owner-PIN reset wiping sessions with zero auto-login, PIN lockout enforcement, audited `defineAction` item price updates). |
| **`P7-T05`** | Atomic `defineAction` Purchase + VAT Input GL + Settlement (including rollback when period is closed), `Day-1 Blank Company` persistence across `seedCairoDemoDatabase` restart, binary `XLSX/CSV` export, and AES-256 backup. |
| **`P7-T06`** | Offline React/Vite RTL bundle serving, live `PluginErrorBoundary` & `ui_slots` plugin integration, `Retail ↔ Cafe` preset switching, and UI/API PIN-approved + rejected `NexPilot` proposals. |

---

## 4. بوابة القبول والاعتماد (`acceptance/phase-7/run`)
- `node scripts/verify-signoff.mjs --phase 6`
- `pnpm verify && bash scripts/lint-forbidden.sh && node scripts/lint-plugin-boundaries.mjs`
- `docs/adr/ADR-018-phase7-harness-security-and-webshell.md`
- `docs/diagrams/phase-7.mmd` + `docs/diagrams/phase-7.html`
- مراجعة مستقلة على محورين (`docs/reviews/phase-7-review.md`) ← توقيع **`antigravity-reviewer`** وتاج **`phase-7-accepted`**.
