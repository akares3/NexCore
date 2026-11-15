# AGENTS.md — NexCore ERP Engineering Constitution (v2.5)

You are building **NexCore**, an Agent-Native, CLI-First, Offline-First Modular ERP (Cafe & Restaurant F&B edition).
The founder is a domain expert and non-coder. Always explain your work in plain Egyptian Arabic while keeping technical terms in English.

## 1. Non-Negotiable Architecture, Schema & Financial Rules
- **100% TypeScript Monorepo & 61-Table DDL Fidelity:**
  - Implement all **61 tables**, **16 SQLite triggers**, and **all seed rows** (35 accounts, 7 roles, 66 permissions) strictly as written in **Appendix E** of `nexcore_master_plan_v2.5.md`.
- **Zero Linter / Type Bypass (`noInlineConfig: true`):**
  - `any`, `@ts-ignore`, `eslint-disable`, `vi.mock`, and `jest.mock` are strictly forbidden across `packages/**`, `modules/**`, and `apps/**`.
- **Cryptographic Gate Sign-Off (`acceptance-result.json` -> Reviewer `signoff.json`):**
  - Gate scripts write `acceptance-result.json` only. Only the independent Reviewer (**OpenCode**) runs `node scripts/sign-phase.mjs` to write `signoff.json` with `signature_hmac_sha256` and create an annotated tag `git tag -a phase-N-accepted`.
