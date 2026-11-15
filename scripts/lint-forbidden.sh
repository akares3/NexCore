#!/usr/bin/env bash
set -euo pipefail
command -v rg >/dev/null || { echo "FAIL: rg missing"; exit 2; }
mkdir -p packages modules apps
scan() {
  local pattern="$1"
  local extra_args="${2:-}"
  set +e
  out=$(rg -n --no-heading $extra_args "$pattern" packages modules apps)
  rc=$?
  set -e
  if [ $rc -eq 1 ]; then return 0; fi
  if [ $rc -eq 0 ]; then echo "FAIL: Forbidden pattern $pattern"; echo "$out"; return 1; fi
  echo "ERROR: rg failed with rc=$rc"; return 1
}
scan 'eslint-disable|@ts-ignore|vi\.mock|jest\.mock' || exit 1
scan '@ts-expect-error' "-g !**/*.test-d.ts" || exit 1
