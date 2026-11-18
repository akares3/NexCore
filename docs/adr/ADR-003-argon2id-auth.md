# ADR-003: Argon2id Key Derivation & Password/PIN Hashing (`@noble/hashes`)

- **Status:** Accepted (Final)
- **Date:** 2026-11-17
- **Scope:** `packages/core/src/security.ts`, `packages/core/src/backup-engine.ts`

## Context
Phase 1 requires RFC 9106 Argon2id hashing for user PINs/passwords (`users.pin_code_hash`, `users.password_hash`) and per-file key derivation for AES-256-GCM encrypted SQLite backups (`salt` + `nonce`). Node.js 24 and `node:sqlite` do not expose a native built-in Argon2id API, and ADR-001 prohibits native C++ build toolchains (`node-gyp` / Visual Studio Build Tools) so `pnpm install --frozen-lockfile` succeeds on clean machines.

## Decision
NexCore adopts **`@noble/hashes` (`@noble/hashes/argon2.js`)**, an audited zero-dependency pure-JavaScript implementation of Argon2id (`m=19456, t=2, p=1, dkLen=32`) with random 16-byte salts (`crypto.randomBytes(16)`), standard PHC string encoding, and constant-time comparison via `crypto.timingSafeEqual`.

## Consequences
- Zero native compilation dependencies across Windows and Linux.
- Identical Argon2id key derivation drives both PIN verification and AES-256-GCM encrypted database backups (`NXCBK01` format).
- Progressive lockout (5, 10, and 15 failed attempts) and manager PIN override (`core.rbac.override`) run purely in TypeScript + `node:sqlite`.
