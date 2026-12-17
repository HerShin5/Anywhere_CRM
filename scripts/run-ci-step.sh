#!/usr/bin/env bash
# Run a CI test command; on failure, emit the relevant log excerpt as a
# GitHub annotation so the failure reason is visible via the annotations
# API even without log access. GitHub truncates annotation messages to
# ~3.5k chars, so excerpt around the last error marker instead of a raw
# tail (npm's huge "npm error command" echo would crowd out the cause).
# Exit code is preserved.
set -o pipefail
log="$(mktemp)"
"$@" 2>&1 | tee "$log"
code=$?
if [ "$code" -ne 0 ]; then
  python3 - "$log" <<'PYEOF'
import re, sys
text = open(sys.argv[1], errors="replace").read()
text = re.sub(r"\x1b\[[0-9;]*m", "", text)
lines = [l for l in text.splitlines() if not l.startswith("npm error command")]
body = "\n".join(lines)
markers = [m.start() for m in re.finditer(r"(Error:|AssertionError|ENOENT|FAIL|failed|throw new Error)", body)]
start = max(0, markers[-1] - 1200) if markers else max(0, len(body) - 2800)
excerpt = body[start:start + 2800]
excerpt = excerpt.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
print(f"::error title=CI step failed (log excerpt)::{excerpt}")
PYEOF
fi
exit "$code"
