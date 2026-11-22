# دستور العمل والتطوير المعتمد داخل Antigravity Swarm (`NexCore SOP`)

> **المرجع التنظيمي الرسمي من `Phase 7` وحتى الإطلاق الكامل وما بعده.**
> يضمن استمرارية الانضباط المالي والأمني لـ `Phase 0–6` بالكامل داخل **Antigravity** بدون أدوات مراجعة خارجية (`OpenCode`).

---

## 1. الأدوار والنماذج داخل Antigravity Swarm (`Neon` + `Hydrogen` فقط)

| الدور | الموديل المعتمد | المساحة (`Workspace`) | المسؤولية والصلاحيات الصارمة |
| :--- | :--- | :--- | :--- |
| **Coordinator & Planner** | `Gemini 4 Neon` | Root Workspace | يكتب خطة المرحلة في `docs/phases/phase-N-plan.md`، يقارن كل قرار بـ **`ERPNext`**، يوزّع الملفات على عمّال التنفيذ بدون تعارض، يدمج الشغل ويثبّت الكوميتات — **ممنوع يوقّع المرحلة أو يصدر `signoff.json`**. |
| **Builder Workers** | `Gemini 4 Hydrogen (High)` | `workspace: "share"` | ينفّذ الكود والاختبارات (`PN-Txx` في `feature_list.json`) وبوابة `acceptance/phase-N/run` و`docs/diagrams/phase-N.{mmd,html}` والـ `ADR`. **ممنوع تشغيل `scripts/sign-phase.mjs`**. |
| **Fresh Independent Reviewer** | `Gemini 4 Neon (XHigh)` | `inherit` *(بدون `fork` نهائياً)* | يبدأ بمحادثة فاضية تماماً من الصفر، يفحص `git diff phase-(N-1)-accepted..HEAD` على محورين منفصلين، يكتب تقرير `docs/reviews/phase-N-review.md`، وعند **0 P0/P1** يشغّل `bash acceptance/phase-N/run` ثم يوقّع `sign-phase.mjs --phase N --signer antigravity-reviewer`. |

---

## 2. دورة إغلاق أي مرحلة (`Phase Gate Lifecycle`)

1. **التخطيط (`Plan`):** كتابة `docs/phases/phase-N-plan.md` بأرقام اختبارات `PN-T01`..`PN-Txx` ومقارنة كل قرار بـ `D:\Brave Downloads\Gits\erpnext`.
2. **البناء المتوازي (`Build`):** عمّال `Hydrogen` في `workspace: "share"` كل عامل يمتلك مجموعة ملفات مستقلة منعاً لأي تعارض دمج.
3. **التكامل والفحص المبدئي:** دمج الفروع وتشغيل:
   - `pnpm verify` (`typecheck + lint + test + build`)
   - `bash scripts/lint-forbidden.sh`
   - `node scripts/lint-plugin-boundaries.mjs`
   - `node scripts/verify-signoff.mjs --phase <N-1>`
4. **المراجعة المستقلة على محورين (`Two-Axis Fresh Review`):**
   - **المحور 1 — الأمان والمعايير (`Claude-BugHunter` Checklist):**
     - مصادقة الجلسات على كل مسارات API (`HttpOnly Session Cookie` — صفر ثقة في `body.actor_id` أو افتراضي `Owner`).
     - التحقق من صلاحيات الدور على كل مسار (`RBAC / IDOR`) وحماية التقفيل الأعمى (`Blind Close`) من كشف الأرقام المتوقعة للكاشير.
     - عدم وجود `INSERT/UPDATE/DELETE` مباشر من الواجهة أو الـ Plugins على الجداول الحساسة (كل كتابة تمر عبر `defineAction`).
     - حماية الإدخال وحجم الـ Body (`413` limits)، عدم تسريب الأسرار أو رسائل Stack Traces، تعقيم `Content-Disposition` والمسارات.
     - ذرّية العمليات المالية (`Atomic SQLite Transaction`: المخزون + القيد المحاسبي ينجحان معاً أو يتراجعان معاً).
     - صفر `any` / `@ts-ignore` / `@ts-expect-error` / `eslint-disable` / `vi.mock`.
   - **المحور 2 — المطابقة والقبول (`Spec & ERPNext Parity`):**
     - مراجعة كل بند في `docs/phases/phase-N-plan.md` وملف الـ `ADR` المطابق.
     - مطابقة الدقة الحسابية (`piasters` / `milli-piasters` / ضريبة `VAT` / صافي قبل وبعد الضريبة / تطابق المخزون مع الـ `GL`).
     - التأكد من تسجيل `PN-T01`..`PN-Txx` في `feature_list.json` وتطابقها مع JUnit XML ووجود `docs/diagrams/phase-N.{mmd,html}` وأيضاً `acceptance/phase-N/run`.
5. **القرار والتوقيع (`Verdict & Sign-Off`):**
   - **أي `P0` أو `P1`:** يكتب المراجع **`VERDICT: REJECTED`** ← يعالج عمّال `Hydrogen` الملاحظات ← يُعاد التثبيت والمراجعة.
   - **عند `0 Blockers`:** يكتب المراجع `docs/reviews/phase-N-review.md` ← يثبّت التقرير في Git ← يشغّل `bash acceptance/phase-N/run` ← يوقّع `node scripts/sign-phase.mjs --phase N --signer antigravity-reviewer` ← يتأكد من نجاح `node scripts/verify-signoff.mjs --phase N` ← يُعلن **`VERDICT: ACCEPTED`** وتاج **`phase-N-accepted`**.

---

## 3. مصفوفة المستودعات المرجعية (`D:\Brave Downloads\Gits`)

| المستودع | الترخيص | نوع الاستفادة المعتمدة في NexCore | أين يظهر أثره؟ |
| :--- | :--- | :--- | :--- |
| **`erpnext`** | GPLv3 | **مرجع دومين وألجوريزم وتصميم Clean-Room فقط** (ممنوع نسخ كود Python/GPL مباشرة) | مقارنة كل قرار معماري ومالي + `Espresso` UI (`Phase 8`) + تقارير `Layer A` (`Phase 10`) + `v2.6` (`Phase 12`). |
| **`deepseek-harness`** | MIT | تكييف معمارية `Everything-is-a-Plugin` (`Context`, `inject`, `effect()`, Typed Hooks, `CapabilitySeams`) | `Phase 7` (`packages/plugin-harness`) و`Phase 8` (مدير الـ Plugins). |
| **`t3code`** | MIT | تكييف Pure TS لمنطق تشغيل CLI Agents وحل Windows shims و`ACP/MCP Bridge` + نمط `Electron` | `Phase 9` (`NexPilot`) و`Phase 11` (`apps/desktop`). |
| **`codegraph`** | MIT | تكييف مباشر لـ `StdioTransport` JSON-RPC 2.0 + `installer/targets/*` للربط بضغطة زر مع 15+ أداة | `Phase 9` (`NexPilot MCP & Auto-Connect`). |
| **`ponytail`** | MIT | هياكل توزيع الـ `Skills` والـ Manifests عبر أدوات الـ AI المختلفة | `Phase 9` (`nexcore-erp` Skill Bundle). |
| **`archify`** | Apache-2.0 / MIT | نمط صفحات الرسومات المعمارية الأوفلاين التفاعلية + Print PDF | `docs/diagrams/phase-N.html` من `Phase 7` فصاعداً و`pitch-deck.html`. |
| **`Claude-BugHunter`** | MIT / CC-BY-4.0 | قائمة فحص ثغرات الأمان والـ IDOR والـ Auth للمراجع المستقل | دستور المراجعة في `docs/PROCESS.md`. |
| **`CLI-Anything`** | Apache-2.0 | مفاهيم CLI ذات خرج JSON + Human موحّد للـ Agents | تطوير أدوات CLI (`Phase 9+`). |
| **`e2e`** | Apache-2.0 | مفهوم اختبارات E2E المسجّلة تلقائياً بعد استقرار الواجهة | QA الآلي (`Phase 10+`). |
| **`minimind`** | Apache-2.0 | مرجع تدريب نموذج لغوي أوفلاين صغير على GPU شخصي | فتحة `NexPilotProvider` ما بعد الإطلاق (`Phase 12`). |
| **`archify` (سابقاً)** | — | *(تم تحليل النسخة المكتملة وتغطيتها في الصف أعلاه)*. | `docs/diagrams/`. |

---

## 4. هيكل المجلدات المعتمد

```text
NexCore/
├── AGENTS.md                    ← الدستور الأعلى (بما فيه مخاطبة المؤسس غير المبرمج)
├── THIRD_PARTY_NOTICES.md       ← إشعارات تراخيص MIT/Apache-2.0 للكود المكيّف
├── feature_list.json            ← سجل اختبارات القبول الرسمية (Phase 0 .. N)
├── nexcore_master_plan_v2.5.md  ← مرجع الـ 61 جدول و16 Trigger
├── packages/                    ← النواة: database, core, sync-engine, plugin-harness (+ لاحقاً ui, nexpilot)
├── modules/                     ← الدومين: inventory, accounting, pos
├── apps/                        ← التطبيقات: web-shell, owner-pwa, desktop
├── scripts/                     ← فحوصات الجودة وحدود النواة والتوقيع المشفّر
├── acceptance/                  ← بوابات القبول الرسمية phase-0..phase-N/run
└── docs/
    ├── PROCESS.md               ← هذا المستند (دستور Swarm & QA)
    ├── 00-INDEX.md .. 06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md
    ├── pitch-deck.html
    ├── adr/                     ← ADR-001..013 محمية + ADR-014 وما بعدها
    ├── diagrams/                ← phase-0..N.{mmd,html}
    ├── phases/                  ← خطط المراحل المرقّمة (phase-7-plan.md ...)
    └── reviews/                 ← تقارير المراجع المستقل (phase-7-review.md ...)
```
