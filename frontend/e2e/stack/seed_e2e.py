#!/usr/bin/env python3
"""Seed the `e2e` profile from the frontend tree (FE-161).

The frontend does not change `backend/**`, and the e2e profile belongs to the
e2e contour, so the profile lives in ./seed/e2e.json. backend/scripts/seed.py
reads its sets from the directory its command names (--dir, BE-232; it once
read a module-level PROFILES_DIR this wrapper pointed here); this wrapper
runs the stock `main()` with `--dir ./seed --profile e2e`.

Usage (same environment as the backend: backend/ci.env + DATABASE_URL, ...):
    python frontend/e2e/stack/seed_e2e.py [--reset] [--dry-run] ...
Extra arguments pass through to seed.py.

If seed.py renames main(), this fails loudly instead of seeding nothing.
"""

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parents[2] / "backend"

for p in (BACKEND / "scripts", BACKEND):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import seed  # noqa: E402

if not hasattr(seed, "main"):
    raise SystemExit(
        "seed_e2e.py: backend/scripts/seed.py has no `main` any more; "
        "update frontend/e2e/stack/seed_e2e.py to match."
    )

sys.argv = [sys.argv[0], "--dir", str(HERE / "seed"), "--profile", "e2e", *sys.argv[1:]]
sys.exit(seed.main())
