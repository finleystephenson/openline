#!/bin/sh
# Stop hook: fast check only (typecheck; this repo has no linter). Exit 2 sends the output back to the
# agent so it fixes the problem before finishing. Never run the full suite or evals here.
# Skip when this hook already blocked once in the same turn, so a stubborn failure cannot loop forever.
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
case "$(cat)" in *'"stop_hook_active":true'* | *'"stop_hook_active": true'*) exit 0 ;; esac
# A hard 18 second cap, so the hook can never hang the agent.
out=$(perl -e 'alarm 18; exec @ARGV or exit 127' -- npx --no-install tsc --noEmit 2>&1) || {
  printf 'Typecheck failed:\n%s\n' "$out" >&2
  exit 2
}
exit 0
