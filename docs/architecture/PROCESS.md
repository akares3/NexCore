# دستور العمل والتطوير المعتمد داخل Antigravity Swarm + OpenSpec (`NexCore SOP`)

> **المرجع التنظيمي الرسمي لدورة العمل والمراجعة.**  
> **الدستور الأعلى للتواصل والقيود الهندسية:** [AGENTS.md](../../AGENTS.md) · **البوصلة الحية:** [OWNER_VISION.md](../../OWNER_VISION.md) · **المواصفات الحية:** [openspec/config.yaml](../../openspec/config.yaml).  
> **قاعدة التوثيق الآلي (إلزامية):** قبل أي كوميت مرحلة أو توقيع شغّل `pnpm docs:sync && pnpm docs:check`؛ أي فشل (`DOCS_OUT_OF_SYNC`) يوقف القفل.

---

## 1. الأدوار والنماذج داخل Antigravity Swarm (`Neon` + `Hydrogen` فقط)

| الدور                          | الموديل المعتمد                 | المساحة (`Workspace`)             | المسؤولية والصلاحيات الصارمة                                                                                                                                                                                                                                                                          |
| :----------------------------- | :------------------------------ | :-------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Coordinator & Planner**      | `Gemini 4 Neon`                 | Root Workspace                    | ينشئ مقترح المرحلة حصرياً داخل `openspec/changes/phase-N-...` (بدون تكرار `docs/phases/phase-N-plan.md` من المرحلة 10 فصاعداً)، يقود بوابتَي **`Clarify`** و**`Goldfish Pre-Code Review`**، يوزّع الملفات على عمّال التنفيذ بدون تعارض، ويدمج الشغل — **ممنوع يوقّع المرحلة أو يصدر `signoff.json`**. |
| **Goldfish Pre-Code Reviewer** | `Gemini 4 Neon` *(بدون `fork`)* | Read-Only / `inherit`             | مراجع بذاكرة فاضية تماماً قبل كتابة أي سطر كود، يراجع `openspec/changes/<change>/` على 3 فلاتر صارمة لمنع التعقيد والأخطاء المخفية قبل إطلاق الـ Builders.                                                                                                                                            |
| **Builder Workers**            | `Gemini 4 Hydrogen (High)`      | `workspace: "share"`              | ينفّذ الكود والاختبارات (`PN-T01`..`PN-Txx` في `feature_list.json`) وبوابة `acceptance/phase-N/run` والـ `ADR` في `docs/architecture/adr/` والرسم في `docs/history/diagrams/phase-N.{mmd,html}`. **ممنوع تشغيل `scripts/sign-phase.mjs`**.                                                            |
| **Fresh Independent Reviewer** | `Gemini 4 Neon (XHigh)`         | `inherit` *(بدون `fork` نهائياً)* | يبدأ بمحادثة فاضية تماماً من الصفر، يفحص `git diff phase-(N-1)-accepted..HEAD` على محورين منفصلين، يكتب تقرير `docs/history/reviews/phase-N-review.md`، وعند **0 P0/P1** يشغّل `bash acceptance/phase-N/run` ثم يوقّع `sign-phase.mjs --phase N --signer antigravity-reviewer`.                       |

---

## 2. دورة إغلاق أي مرحلة (`OpenSpec + Clarify + Goldfish + Swarm`)

1. **الاستطلاع والمقترح (`OpenSpec Propose`):** قراءة `OWNER_VISION.md` ← `AGENTS.md` ← `PROJECT_STATUS.md` ← `openspec/specs/`، وفتح تغيير جديد داخل `openspec/changes/phase-N-.../` بمقارنة مباشرة مع `D:\Brave Downloads\Gits\erpnext`.
2. **بوابة التوضيح — `Clarify Gate` *(مستوحاة من GitHub Spec-Kit)*:**
   - قبل تجميد خطة أي مرحلة أو كتابة كود، يطرح المنسّق **3 إلى 5 أسئلة حاسمة بالعربية المصرية البسيطة** لتصفية أي غموض تجاري أو محاسبي أو أمني أو في تجربة المستخدم، ويعتمد إجابات المؤسس داخل المقترح (وتُحدَّث `OWNER_VISION.md` لو طرأ أي تعديل على البوصلة).
3. **بوابة المراجعة قبل الكود — `Goldfish Pre-Code Review` *(مستوحاة من Google Elephant-Goldfish Model — بدون `fork`)*:**
   - قبل إطلاق عمّال التنفيذ (`Builders`)، يفحص مراجع بذاكرة فاضية تماماً مقترح `openspec/changes/<change>/` ضد ملفات المستودع الحقيقية على **3 فلاتر إلزامية**:
     1. **البساطة ومنع التضخم (`Simplicity & Anti-Bloat`):** رفض أي تجريد زائد أو تعقيد غير مناسب لمحلات أوفلاين أو اعتماد دائري بين الحزم.
     2. **اكتمال المواصفة بدون افتراضات مخفية (`Spec Completeness`):** كشف أي كسر محتمل لاختبارات `phase-0..9` المختومة أو تقارير الضريبة والأرباح أو فحوصات الحدود والتكافؤ.
     3. **التوافق التام مع المعمارية (`Architectural Alignment`):** التحقق من التوافق مع `Everything-is-a-Plugin`، قفل `403 PLUGIN_DISABLED`، التكافؤ التام `Agent-Native`، والجرد المستمر (`Stock-vs-GL Parity`).
   - لا يبدأ البناء إلا بعد معالجة كل ملاحظات المراجع وموافقة المؤسس على الخطة المصفّاة.
4. **البناء المتوازي (`Build`):** عمّال `Hydrogen` في `workspace: "share"` بملكية ملفات غير متقاطعة.
5. **التكامل وبوابات الفحص الآلي:**
   - `pnpm verify` (`typecheck + lint + test + build`)
   - `bash scripts/lint-forbidden.sh`
   - `pnpm lint:boundaries`
   - `pnpm lint:parity` (تكافؤ 100% بين الويب والـ CLI والـ MCP — أي استعلام كتابة مباشر يوقف البناء كـ P0 Blocker)
   - `node scripts/verify-signoff.mjs --phase <N-1>`
   - `pnpm docs:sync && pnpm docs:check`
6. **المراجعة المستقلة على محورين (`Two-Axis Fresh Review`):**
   - **المحور 1 — الأمان والمعايير (`Claude-BugHunter` Checklist):**
     - جلسات `HttpOnly` + صلاحيات `RBAC / IDOR` + قفل `403 PLUGIN_DISABLED` (سيرفر و`MCP`) + عدم تخطي `Owner PIN` أو `Developer PIN` + حماية `Blind Close`.
     - عدم وجود كتابة SQL مباشرة خارج `defineAction`، التزام النصوص المختصرة (`1–3` كلمات للأزرار) ودعم `AR/EN` بثبات الشريط الأيسر `52px`.
     - ذرّية المعاملات المالية والمخزنية (`Atomic SQLite Transaction` + `Stock-vs-GL Parity`) وحماية الفترات المغلقة.
     - صفر `any` / `@ts-ignore` / `@ts-expect-error` / `eslint-disable` / `vi.mock` / `jest.mock`.
   - **المحور 2 — المطابقة والقبول (`Spec & ERPNext Parity`):**
     - مطابقة كل متطلب في `openspec/changes/phase-N-.../` و`ADR` المطابق، ودقة القروش والملي-قروش وضريبة `VAT` ومطابقة المخزون مع الدفتر العام.
     - تسجيل `PN-T01`..`PN-Txx` في `feature_list.json` وتطابقها مع JUnit XML ووجود `docs/history/diagrams/phase-N.{mmd,html}` و`acceptance/phase-N/run`.
7. **القرار والتوقيع والأرشفة (`Verdict, Sign-Off & OpenSpec Archive`):**
   - **أي `P0` أو `P1`:** **`VERDICT: REJECTED`** ← معالجة ← إعادة مراجعة.
   - **عند `0 Blockers`:** يكتب المراجع `docs/history/reviews/phase-N-review.md` ← يشغّل `bash acceptance/phase-N/run` ← يوقّع `node scripts/sign-phase.mjs --phase N --signer antigravity-reviewer` ← يؤرشف التغيير في `openspec/changes/archive/` ويحدّث `openspec/specs/` و`PROJECT_STATUS.md` و`docs/business/understand/knowledge-graph.json`.

---

## 3. مصفوفة المستودعات المرجعية (`D:\Brave Downloads\Gits`)

| المستودع | الترخيص | نوع الاستفادة المعتمدة في NexCore | أين يظهر أثره؟ |
| :--- | :--- | :--- | :--- |
| **`erpnext`** | GPLv3 | **مرجع دومين وألجوريزم وتصميم Clean-Room فقط** (صفر نسخ كود) | الجرد المستمر `Stock-vs-GL` + إقفال `3030` + `Espresso` UI (`Phase 8`) + تقارير `Layer A` (`Phase 10`) + `v2.6` (`Phase 13 / V2.1`). |
| **`twenty`** | AGPLv3 *(النواة)* / MIT *(UI & Skills)* | **مرجع UX Clean-Room للعملاء فقط** (`AGPLv3` محظور نسخه) | فلاتر العملاء وكارت `Timeline` (`Phase 8`) + `Skills` (`Phase 9`). |
| **`OpenSpec`** | MIT | هيكل المواصفات الحية ومقترحات التغيير والأرشفة (`openspec/`) | المصدر الحي الوحيد للمواصفات وخطط المراحل (مع بوابتَي `Clarify` و`Goldfish`). |
| **`Understand-Anything`** | MIT | خريطة الفهم التفاعلية الأوفلاين للمؤسس غير المبرمج | [nexcore-map.html](../business/nexcore-map.html) + [knowledge-graph.json](../business/understand/knowledge-graph.json). |
| **`deepseek-harness`** | MIT | معمارية `Everything-is-a-Plugin` (`NexCorePluginRuntime`, `inject`, `effect()`, Hooks, `CapabilitySeams`) | `packages/plugin-harness` + تفكيك سيرفر الويب لـ 8 إضافات و`ClientPluginRegistry` وفك ربط الـ 5 مناطق (`Phase 11`). |
| **`OpenMausBot`** | Apache-2.0 *(النواة خارج `enterprise/` فقط)* | نمط محرك **`ACP`** الموحد (`OpenCode` + `Antigravity`) + `Ollama` وواجهة الشات المدمجة وتبويب `Config` وكروت الاعتماد (Clean-Room بدون أي كود من `enterprise/` أو تضخم سحابي) | `Phase 11` (`NexPilot` Embedded Chat + `Config` Tab). |
| **`t3code`** | MIT | Pure TS لتشغيل CLI Agents وحل Windows shims + بروتوكول ACP + نمط `Electron` | `Phase 9` & `Phase 11` (`NexPilot`) و`Phase 12` (`apps/desktop` Electron). |
| **`codegraph`** | MIT | `StdioTransport` JSON-RPC 2.0 + `Auto-Connector` بضغطة زر | `Phase 9` (`NexPilot MCP & Auto-Connect`). |
| **`ponytail`** | MIT | هياكل توزيع حزمة `nexcore-erp` Skills | `Phase 9` (`NexPilot Skills`). |
| **`archify`** | Apache-2.0 / MIT | صفحات الرسومات المعمارية الأوفلاين التفاعلية + Print PDF | `docs/history/diagrams/*.html` و[pitch-deck.html](../business/pitch-deck.html). |
| **`Claude-BugHunter`** | MIT / CC-BY-4.0 | قائمة فحص ثغرات الأمان والـ IDOR والـ Auth للمراجع المستقل | قائمة الفحص الأمني في هذا المستند. |
| **`CLI-Anything`** | Apache-2.0 | خرج CLI موحّد للـ Agents | `packages/core/src/cli.ts`. |
| **`e2e`** | Apache-2.0 | اختبارات E2E المسجّلة بعد استقرار الواجهة | `Phase 12+`. |
| **`minimind`** | Apache-2.0 | مرجع تدريب نموذج لغوي أوفلاين صغير | فتحة `nexpilotProvider` في `V2`. |
