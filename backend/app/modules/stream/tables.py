"""Every table of the meetings, for the metadata (main.py, migrations/env.py):
the core's, and those a connector keeps for itself -- its package's models.py,
if it has one."""

import importlib
import pkgutil

import app.modules.stream.models  # noqa: F401
from app.modules.stream import connectors

for _package in pkgutil.iter_modules(connectors.__path__):
    _name = f"{connectors.__name__}.{_package.name}"
    if any(
        m.name == "models"
        for m in pkgutil.iter_modules(importlib.import_module(_name).__path__)
    ):
        importlib.import_module(f"{_name}.models")
