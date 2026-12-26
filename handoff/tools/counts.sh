#!/usr/bin/env bash
# Mechanical counts of circumstance-dependent shapes in test files, for two refs.
# usage: counts.sh <refA> <refB>   (run from inside a checkout of the repository)
set -u
A="${1:-origin/main}"; B="${2:-origin/develop}"
T=(-- '*.test.ts' '*.test.tsx' '*.ptytest.ts' '*.bintest.ts' '*.disttest.ts' '*.spec.ts' '*.test.mjs' '*.test.js' ':!node_modules')
cnt(){ git grep -cE "$1" "$2" "${T[@]}" 2>/dev/null | awk -F: '{s+=$NF;f++} END{printf "%d in %d files", s+0, f+0}'; }
for p in 'expect\((Date\.now\(\)|performance\.now\(\)) *-' 'vi\.waitFor\(' 'new Promise\(\(?[a-zA-Z_]+\)? *=> *setTimeout\([a-zA-Z_]+, *[0-9_]+\)' 'await (sleep|delay|wait)\([0-9_]+\)' '\b(it|test|describe)\.skip\(' 'skipIf\(|runIf\(' 'retry: *[1-9]|\.retry\(' '\}, *[0-9_]{4,}\);?$' 'toBeLessThan\([0-9_]+\); *//.*ms|elapsed|durationMs\)\.toBeLessThan' "process\.platform *(===|!==) *'win32'\) *(return|\{ *return)"; do
  printf '%-78s %s: %-20s %s: %s\n' "$p" "$A" "$(cnt "$p" "$A")" "$B" "$(cnt "$p" "$B")"
done
echo
C=(-- '*.ts' '*.mts' '*.js' '*.mjs' '*.json' '*.yml' ':!node_modules' ':!pnpm-lock.yaml')
for p in 'fileParallelism: *false' 'passWithNoTests' 'testTimeout|hookTimeout'; do
  a=$(git grep -cE "$p" "$A" "${C[@]}" | awk -F: '{s+=$NF} END{print s+0}')
  b=$(git grep -cE "$p" "$B" "${C[@]}" | awk -F: '{s+=$NF} END{print s+0}')
  printf '%-40s %s: %-6s %s: %s\n' "$p" "$A" "$a" "$B" "$b"
done
echo
for r in "$A" "$B"; do
  n=$(git ls-tree -r --name-only "$r" -- .github scripts/harness | while read -r f; do git show "$r:$f" | wc -l; done | awk '{s+=$1} END{print s+0}')
  echo "harness lines (.github + scripts/harness) at $r: $n"
done
