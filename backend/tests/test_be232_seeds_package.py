# =============================================================================
# VELO -- Tests: the seed's sets from a brand's package (BE-232)
# =============================================================================
#
# telegram_id band: 72240-72259 (the fixture's master; its student is
# synthetic, 699901, as a set's students must be).
#
# BAND PROVENANCE. On 2026-12-06 72240-72259 opened the free window
# 72240-72769 of free_windows() over ALLOWED_SPACE.
#
# The package: tests/fixtures/seeds/ -- the form of a brand's seeds/
# directory. What is pinned:
#   - scripts/seed_package.py, the check the machine runs (`seed.py
#     --validate <dir>`): the clean fixture passes; every rule refuses its
#     own breach, naming the file and the key; the check needs nothing of
#     the application (it runs with an empty environment);
#   - scripts/seed.py: the sets of the directory --dir names, a seed and a
#     reset from it; no directory there -> exit 1, nothing written.
# =============================================================================

import json
import os
import shutil
import subprocess
import sys
from collections.abc import AsyncGenerator
from pathlib import Path

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.practices.models import Practice
from scripts import seed, seed_package
from tests.helpers import full_cleanup_range

_TID_MIN = 72240
_TID_MAX = 72259

BACKEND = Path(__file__).resolve().parents[1]
FIXTURE = BACKEND / "tests" / "fixtures" / "seeds"
SEED_PY = BACKEND / "scripts" / "seed.py"
_PREFIX = "[t232]"


@pytest.fixture
def package(tmp_path: Path) -> Path:
    """A copy of the fixture package to break."""
    target = tmp_path / "seeds"
    shutil.copytree(FIXTURE, target)
    return target


def _set(package: Path, name: str = "demo") -> dict:
    return json.loads((package / f"{name}.json").read_text(encoding="utf-8"))


def _write(package: Path, data: dict, name: str = "demo") -> None:
    (package / f"{name}.json").write_text(json.dumps(data), encoding="utf-8")


# ===========================================================================
# The check
# ===========================================================================


def test_the_fixture_package_is_clean() -> None:
    assert seed_package.check_package(FIXTURE) == []


def _break_manifest(text: str):
    def apply(p: Path) -> None:
        (p / "primer-package.yaml").write_text(text, encoding="utf-8")

    return apply


def _break_set(change):
    def apply(p: Path) -> None:
        data = _set(p)
        change(data)
        _write(p, data)

    return apply


def _drop_manifest(p: Path) -> None:
    (p / "primer-package.yaml").unlink()


def _add_file(p: Path) -> None:
    (p / "notes.txt").write_text("x", encoding="utf-8")


def _add_dir(p: Path) -> None:
    (p / "more").mkdir()


def _add_symlink(p: Path) -> None:
    (p / "link.json").symlink_to(p / "demo.json")


def _make_executable(p: Path) -> None:
    (p / "demo.json").chmod(0o755)


def _upper_name(p: Path) -> None:
    (p / "demo.json").rename(p / "Demo.json")


def _not_json(p: Path) -> None:
    (p / "demo.json").write_text("{", encoding="utf-8")


def _second_set_same_prefix(p: Path) -> None:
    _write(p, _set(p), name="other")


def _no_set(p: Path) -> None:
    (p / "demo.json").unlink()


@pytest.mark.parametrize(
    ("breach", "said"),
    [
        (_drop_manifest, "primer-package.yaml: missing"),
        (_break_manifest("schema: 1\ncontract: 1.0\n"), "quoted point"),
        (_break_manifest('schema: 1\ncontract: "2.0"\n'), "reads contract 1.x"),
        (_break_manifest('schema: 2\ncontract: "1.0"\n'), "`schema: 1`"),
        (_add_file, "notes.txt: neither a set"),
        (_add_dir, "more: a directory"),
        (_add_symlink, "link.json: a symlink"),
        (_make_executable, "demo.json: executable"),
        (_upper_name, "Demo.json: neither a set"),
        (_not_json, "demo.json: not JSON"),
        (_second_set_same_prefix, "title_prefix `[t232]` is also"),
        (_no_set, "no set"),
        (_break_set(lambda d: d.update(extra=1)), "unknown key `extra`"),
        (_break_set(lambda d: d.pop("title_prefix")), "`title_prefix` must be"),
        (
            _break_set(lambda d: d["students"][0].update(telegram_id=388101199)),
            "is not synthetic",
        ),
        (
            _break_set(lambda d: d["students"].append(dict(d["students"][0]))),
            "key `s` is used twice",
        ),
        (
            _break_set(lambda d: d["practices"][0].update(master="nobody")),
            "master `nobody` is no master",
        ),
        (
            _break_set(lambda d: d["practices"][0].pop("direction")),
            "`direction` must be",
        ),
        (
            _break_set(
                lambda d: d["practices"][0].update(audience={"school": "Nowhere"})
            ),
            "school `Nowhere` is no school",
        ),
        (
            _break_set(
                lambda d: d["practices"][0].update(
                    attendees=[{"student": "ghost", "booking_status": "confirmed"}]
                )
            ),
            "student `ghost` is no student",
        ),
        (
            _break_set(
                lambda d: d.update(schools=[{"name": "S", "curator": "nobody"}])
            ),
            "curator `nobody` is no master",
        ),
    ],
)
def test_each_rule_refuses_its_breach(package: Path, breach, said: str) -> None:
    breach(package)
    problems = seed_package.check_package(package)
    assert any(said in p for p in problems), problems


def _cli(*argv: str, env: dict[str, str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SEED_PY), *argv],
        capture_output=True,
        text=True,
        env=env,
        cwd=BACKEND,
        timeout=60,
    )


def test_the_machine_s_check_needs_nothing_of_the_application(package: Path) -> None:
    """`seed.py --validate <dir>` as the machine runs it: no settings, no
    database -- an environment with nothing but PATH. Clean -> 0; a breach
    -> 1 with the problem; anything beside --validate -> 2."""
    bare = {"PATH": os.environ.get("PATH", "")}
    clean = _cli("--validate", str(FIXTURE), env=bare)
    assert clean.returncode == 0, clean.stderr
    assert "clean" in clean.stdout

    _not_json(package)
    dirty = _cli("--validate", str(package), env=bare)
    assert dirty.returncode == 1
    assert "demo.json: not JSON" in dirty.stderr

    mixed = _cli("--validate", str(FIXTURE), "--profile", "demo", env=bare)
    assert mixed.returncode == 2


def test_the_primer_slot_validates_with_this_command() -> None:
    """The slot as the machine reads it: these four keys and no other. The
    subdirectory of the brand's repository is the passport's (`subpath` of
    packages.seeds there, pridem stacks/passport.py); in the slot the
    machine refuses it (extra_forbidden) -- this test once held it there."""
    import yaml

    slot = yaml.safe_load((BACKEND.parent / "primer.yaml").read_text())["packages"][
        "seeds"
    ]
    assert slot["validate"] == "python scripts/seed.py --validate <dir>"
    assert slot["contract"] == f">={seed_package.SEEDS_CONTRACT_MAJOR},<" + str(
        seed_package.SEEDS_CONTRACT_MAJOR + 1
    )
    assert slot["mount"] == [{"service": "app", "path": "/srv/seeds"}]
    assert slot["apply"] == "runtime"
    assert sorted(slot) == ["apply", "contract", "mount", "validate"]


# ===========================================================================
# Seeding from a directory
# ===========================================================================


@pytest.fixture
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def wipe() -> None:
        await db_session.execute(
            delete(Practice).where(Practice.title.startswith(_PREFIX))
        )
        await full_cleanup_range(db_session, _TID_MIN, _TID_MAX)
        await db_session.commit()

    await wipe()
    yield
    await wipe()


async def _titles() -> list[str]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(Practice.title).where(Practice.title.startswith(_PREFIX))
                )
            ).scalars()
        )


@pytest.mark.asyncio
async def test_a_seed_and_a_reset_from_the_directory_named(cleanup) -> None:
    """The sets of --dir: the fixture's `demo` seeds its practice under its
    prefix; --reset-only takes it back."""
    args = seed._parse_args(["--dir", str(FIXTURE), "--profile", "demo"])
    assert await seed.main_async(args) == 0
    assert await _titles() == [f"{_PREFIX} Morning"]

    args = seed._parse_args(
        ["--dir", str(FIXTURE), "--reset-only", "--profile", "demo"]
    )
    assert await seed.main_async(args) == 0
    assert await _titles() == []


def test_no_directory_there_is_exit_1_and_nothing_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A passport with no seeds package mounts nothing: /srv/seeds is not
    there. The command says so and runs no seed (main_async is not
    reached)."""
    reached: list[bool] = []

    async def never(args) -> int:
        reached.append(True)
        return 0

    monkeypatch.setattr(seed, "main_async", never)
    monkeypatch.setattr(
        sys, "argv", ["seed.py", "--dir", str(tmp_path / "absent"), "--profile", "demo"]
    )
    assert seed.main() == 1
    assert reached == []
