#!/bin/bash
set -euo pipefail
out=public/releases
mkdir -p "$out"
base=APEX_QUANT_PRO_FINAL
pack(){
 local name="$1";shift
 git archive --format=zip --prefix=APEX_QUANT_PRO/ -o "$out/${base}_$name.zip" HEAD -- "$@"
 unzip -tq "$out/${base}_$name.zip"
}
pack SOURCE .
pack FRONTEND src/app/*.tsx src/app/globals.css public
pack BACKEND src/app/api src/db src/engine drizzle drizzle.config.ts
pack ENGINE src/engine
pack RESEARCH src/engine tests BACKTESTING_REPORT.md MODEL_REGISTRY.md
pack DEPLOY package.json package-lock.json .env.example drizzle drizzle.config.ts scripts DEPLOYMENT.md next.config.ts
pack DOCUMENTATION '*.md'
tmp=$(mktemp -d);trap 'rm -rf "$tmp"' EXIT
unzip -q "$out/${base}_SOURCE.zip" -d "$tmp"
git ls-files | while read -r f;do cmp "$f" "$tmp/APEX_QUANT_PRO/$f";done
if unzip -Z1 "$out/${base}_SOURCE.zip"|grep -E '/(node_modules|\.next|\.git)/|/\.env$|\.zip$'; then exit 1;fi
(cd "$out";sha256sum ${base}_*.zip > ${base}_SHA256SUMS.txt;sha256sum -c ${base}_SHA256SUMS.txt)
