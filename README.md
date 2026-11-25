# NexCore — Business OS by NexSolutions

نظام تشغيل بيزنس محلي (Offline-First، Agent-Native) مبني على مبدأ **Everything-is-a-Plugin**: نواة ثابتة (Launcher + متجر إضافات + أمان + دفتر مالي موحد `NexBooks`) وكل نشاط (كاشير، مطبخ، مخازن، عملاء، وقريباً عهد/مقاولات/موبيليا) **إضافة اختيارية**.

## ابدأ من هنا (ترتيب القراءة)
1. [OWNER_VISION.md](./OWNER_VISION.md) — بوصلة رؤية المؤسس (تُحدَّث مع أي توجيه جديد).
2. [AGENTS.md](./AGENTS.md) — الدستور الهندسي وقواعد التواصل.
3. [PROJECT_STATUS.md](./PROJECT_STATUS.md) — الحالة الحية وآخر مرحلة مختومة.
4. [docs/00-INDEX.md](./docs/00-INDEX.md) — فهرس التوثيق · [docs/PROCESS.md](./docs/PROCESS.md) — دورة العمل والمراجعة.
5. آخر مرحلة موقّعة: [docs/reviews/phase-9-review.md](./docs/reviews/phase-9-review.md) · الخارطة القادمة (`Phase 10`): [docs/05-EXECUTION-ROADMAP.md](./docs/05-EXECUTION-ROADMAP.md).

## أوامر أساسية
| الأمر | الوظيفة |
| :--- | :--- |
| `pnpm verify` | typecheck + lint + test + build |
| `pnpm lint:boundaries` | فحص حدود الإضافات (ممنوع SQL مباشر على جداول النواة) |
| `pnpm docs:sync` | مزامنة الحالة الآلية للتوثيق مع آخر مرحلة مختومة |
| `pnpm docs:check` | يفشل (`DOCS_OUT_OF_SYNC`) لو أي توثيق متأخر |
| `pnpm start` | تشغيل الواجهة المحلية |

## قواعد حمراء
61 جدول + 16 Trigger + مراحل `phase-0..9` المختومة لا تُمس · صفر `any`/`@ts-ignore`/`vi.mock` · أوفلاين 100% على Windows · لا نسخ من GPLv3/AGPLv3.
