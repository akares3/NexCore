# Change: Phase 7 Security Hardening, Financial/Transfer Parity & Everything-is-a-Plugin

- **Status:** ARCHIVED & SIGNED (`phase-7-accepted`)
- **Signed Commit Snapshot:** `8c0cb8388159be4d3568297f719061cabcb83a78`
- **Signer:** `antigravity-reviewer` (`Gemini 4 Neon XHigh`, Fresh Independent Context)
- **Verification Gate:** `acceptance/phase-7/run` (`P7-T01` .. `P7-T06` verified)

## Summary of Delivered Capabilities
1. **Web Shell Session Security & PIN Override Hardening (`apps/web-shell`, `modules/pos`):**
   - `HttpOnly; SameSite=Lax` session store (`12h` TTL), `401` unauthenticated guard across APIs, `403` role RBAC, Blind Close masking on `/api/shifts` for cashiers and open shifts, Owner-only `PIN`-verified `/api/system/reset` wiping all sessions with zero auto-login, `1 MiB` JSON payload cap (`413`), and sanitized `Content-Disposition` export headers.
   - Zero spoofable `body.actor_id` fallbacks; strict `verifyManagerPinIfProvided` (`403 OVERRIDE_ROLE_FORBIDDEN` for non-manager/owner), `overrideByUserId === payloadApproverId` check (`403 APPROVER_MISMATCH`), and `403 MANAGER_PIN_REQUIRED` against forged `approved_by*` fields.
2. **Financial & Stock-vs-GL Parity (`ERPNext` Clean-Room Reference):**
   - Atomic `defineAction` mutations for branches, warehouses, categories, items, purchases, and supplier settlements with VAT input & AP GL entries (`journal_entry_id`) rolling back cleanly on closed accounting periods.
   - Balanced shrinkage GL (`DR inventory_waste_adjustment / CR inventory_asset`) inside `transfer.confirmReceive`, rejecting duplicate or unknown transfer items.
   - Single-multiplication modifier math on `overrideItemPrice`, ex-VAT net unit cost check, `line_food_cost_milli_piasters` recipe discount guard, and `12%` dine-in service charge display.
   - Persistent `Day-1 Blank Company` (`fresh` mode) across restarts, unified `NexCRM` VIP rules (`>= 200,000` piasters or `>= 5` orders) & DB-scoped HMAC keys, and full-field SHA-256 sync digests.
3. **Cordis-Style Reversible Plugin Runtime & Error Isolation:**
   - Pure TypeScript `NexCorePluginRuntime` (`deepseek-harness` MIT pattern) with `ctx.effect()` LIFO cleanup, `provide/get`, `inject`, reverse-dependency guard, `emit/waterfall/bail`, `CapabilitySeams`, multiline SQL boundary linter (`scripts/lint-plugin-boundaries.mjs`), and React `PluginErrorBoundary`.

## Linked Artifacts
- Plan: [phase-7-plan.md](../../../../docs/phases/phase-7-plan.md)
- Architectural Decision: [ADR-018-phase7-harness-security-and-webshell.md](../../../../docs/adr/ADR-018-phase7-harness-security-and-webshell.md)
- Independent Audit Report (Pass 1 Rejected -> P0 Fixed -> Pass 2 Accepted): [phase-7-review.md](../../../../docs/reviews/phase-7-review.md)
- Offline Diagram: [phase-7.html](../../../../docs/diagrams/phase-7.html)
