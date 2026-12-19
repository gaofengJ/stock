"""Single-consumer JSON lines protocol over the backend's private pipes."""

import json
import sys
import traceback

# Reserve stdout for frames. Libraries may write diagnostics during import or a run.
output = sys.stdout
sys.stdout = sys.stderr
from engine import run

for line in sys.stdin:
    try:
        frame = json.dumps(
            run(json.loads(line)),
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        )
    except Exception:
        traceback.print_exc()
        print('{"error":true}', file=output, flush=True)
        break
    print(frame, file=output, flush=True)
