#!/usr/bin/env python3
import re
import sys
from pathlib import Path

MIGRATIONS = Path("packages/database/fresh-migrations")
MAX_IDENTIFIER = 64
TABLE_TARGETS = re.compile(
    r"\b(?:CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE|DROP\s+TABLE(?:\s+IF\s+EXISTS)?"
    r"|RENAME\s+TABLE|TRUNCATE(?:\s+TABLE)?|INSERT(?:\s+IGNORE)?\s+INTO|UPDATE|DELETE\s+FROM"
    r"|CREATE\s+(?:UNIQUE\s+)?INDEX\s+`[^`]+`\s+ON)\s+`([^`]+)`",
    re.IGNORECASE,
)

errors = []
for path in sorted(MIGRATIONS.glob("*.sql")):
    text = path.read_text()
    for table in TABLE_TARGETS.findall(text):
        if not table.startswith("fresh_"):
            errors.append(f"{path}: writes to `{table}`; fork migrations may only change fresh_* tables")
    for identifier in set(re.findall(r"`([^`]+)`", text)):
        if len(identifier) > MAX_IDENTIFIER:
            errors.append(f"{path}: identifier `{identifier}` is {len(identifier)} characters; MySQL allows {MAX_IDENTIFIER}")

for error in errors:
    print(f"::error::{error}")
sys.exit(1 if errors else 0)
