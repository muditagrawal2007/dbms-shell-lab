#!/bin/sh
# Bump the asset version, push and wait for GitHub Pages to rebuild.
set -e
cd "$(dirname "$0")/.."
V=$(grep -o '?v=[0-9]*' index.html | head -1 | tr -dc '0-9')
V=$((V+1))
echo "asset version -> $V"
python3 - "$V" <<'PY'
import re, sys
v = sys.argv[1]
p = 'index.html'
s = open(p).read()
s = re.sub(r'\?v=\d+', '?v=' + v, s)
open(p, 'w').write(s)
PY
git add -A
git -c user.name="muditagrawal2007" -c user.email="muditagrawal2007@users.noreply.github.com" commit -q -m "Bump asset version to $V so browsers pick up the new css and js" || echo "nothing to commit"
git push -q
echo "pushed, waiting for the Pages build…"
for i in $(seq 1 30); do
  sleep 10
  if curl -s "https://muditagrawal2007.github.io/dbms-shell-lab/index.html" | grep -q "?v=$V"; then
    echo "live with ?v=$V"
    exit 0
  fi
done
echo "timed out waiting for the build"
