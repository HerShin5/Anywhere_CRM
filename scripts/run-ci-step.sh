#!/usr/bin/env bash
# Run a CI test command; on failure, emit the log tail as a GitHub
# annotation so the failure reason is visible via the annotations API
# even without log access. Exit code is preserved.
set -o pipefail
log="$(mktemp)"
"$@" 2>&1 | tee "$log"
code=$?
if [ "$code" -ne 0 ]; then
  python3 - "$log" <<'PYEOF'
import re, sys
text = open(sys.argv[1], errors="replace").read()
text = re.sub(r"\x1b\[[0-9;]*m", "", text)
lines=[l for l in text.splitlines() if not l.startswith("npm error command")]
tail = "\n".join(lines)[-8000:].replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
print(f"::error title=CI step failed (log tail)::{tail}")
PYEOF
fi
exit "$code"
