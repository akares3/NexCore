# ADR-011: Phase Sign-Off Verification Pinned to the Signed Commit

- **Status:** Accepted (Final)
- **Date:** 2026-11-17
- **Scope:** `scripts/verify-signoff.mjs`, `acceptance/phase-N/run`, all phase gates `C.0`–`C.6`
- **Deciders:** Independent Reviewer (OpenCode) + Founder approval

## Context

`acceptance-result.json` records `feature_list_sha256` computed over the **entire** `feature_list.json` file, and `signoff.json` signs that digest with HMAC-SHA256.

However, `feature_list.json` is **append-only by design across phases**: gate item `C.N` requires `verify-manifest.mjs --phase N` to find the `test_id`s of phase `N` inside the same global manifest. Therefore every phase must append its own section to that file.

This produced an unavoidable contradiction:

1. Phase 0 was signed at commit `e288f06` with `feature_list_sha256 = bacafb12…df48a2bb`.
2. Phase 1 appended its `"1"` section (required by `C.1` item 11).
3. `verify-signoff.mjs --phase 0` re-hashed the **live** file (`84ece48b…fe17f7`) and failed.
4. Consequently `acceptance/phase-1/run` item 1 could never pass, and the same defect would break `C.2`–`C.6` for every earlier phase.

Measured proof that no tampering occurred:

| Source | SHA-256 of `feature_list.json` |
| :--- | :--- |
| `git show e288f06:feature_list.json` | `bacafb12ea105d3486914ba6df7f327b46041df64487cce795629a35df48a2bb` |
| Recorded inside phase-0 `signoff.json` | `bacafb12ea105d3486914ba6df7f327b46041df64487cce795629a35df48a2bb` |
| Working tree at HEAD `ca574bf` | `84ece48bb62c3aa1118aca5c9c6e13966dc3921f343c207b51f74748e1fe17f7` |

Phase-0 `junit.xml` was unchanged (`4178f280…fe1e68c6`).

## Decision

A phase sign-off attests to the repository state **at the commit it was signed on**, which Git already guarantees immutably. `verify-signoff.mjs` therefore:

1. Recomputes the HMAC over the digests **recorded in `signoff.json`** (single source of truth for what was signed).
2. Verifies `junit.xml` against its **live** file (it is an external artifact, not tracked by Git).
3. Verifies `feature_list.json` against:
   - the **live** file when it still matches (same-phase re-verification), or
   - `git show <signed_commit>:feature_list.json` when the live manifest has legitimately advanced to a later phase.
4. Cross-checks that `signoff.json` and `acceptance-result.json` carry identical digests for the same phase.

The tag/commit binding (`phase-N-accepted` → `signoff.commit_hash` → `acceptance-result.commit_hash`) is unchanged.

## Consequences

- Positive: historical sign-offs remain verifiable forever without re-signing, because the signed manifest is pinned in Git history.
- Positive: the check is stricter than before, since the manifest is now anchored to an immutable commit rather than to a mutable working-tree file.
- Negative: a sign-off no longer detects post-signature edits to `feature_list.json` by itself. Those edits are still governed by the normal Git review of the current phase, and the current phase's own digest is checked against the live file.
- Security unchanged: forging still requires `OPENCODE_REVIEWER_SECRET`. Four adversarial cases (forged HMAC, forged manifest digest, missing JUnit artifact, wrong commit/tag binding) were executed and rejected during review.
- Open follow-up: phase artifacts under `$NEXCORE_ACCEPTANCE_DIR` live outside Git and remain mutable; committing them into the repository would make the JUnit evidence equally immutable (deferred, not required for Phase 1).
