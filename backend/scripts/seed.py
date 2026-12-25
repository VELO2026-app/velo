#!/usr/bin/env python3
# =============================================================================
# VELO Backend -- Profile-driven database seed
# =============================================================================
#
# WHERE THE SETS ARE (BE-232): in a directory the command names -- --dir,
# with no default. The sets of an instance are the brand's seeds package,
# mounted at /srv/seeds of the app by the slot `seeds` of primer.yaml; the
# generic profiles there (demo, loadtest) seed the set of that name from it,
# and the package is checked before a rollout switches to it
# (`--validate <dir>`, scripts/seed_package.py). The core keeps no set.
#
# USAGE, through the deploy machine (primer.yaml, BE-194 part 12): one seed
# of the stack `velo` per set; the operator names it by its key in
# primer.yaml -- the set's name (demo for demo.json):
#   pridem seed velo --profile <key>                           -- `run`: seed
#   pridem seed velo --profile <key> --reset --confirm <srv>   -- `reset`: wipe
#                                                 that profile's data, then seed
#   pridem seed velo --profile <key> --reset-only --confirm <srv>
#                                  -- `reset_only`: wipe that profile's data, stop
#   pridem seed velo --reset-all --confirm <srv>
#                     -- `seeds_reset_all`: wipe the data of EVERY profile, stop
# Each command names the profile's file literally (`--profile <file name>`).
# The machine runs them on the roles of the profile only -- test and
# preview -- and a reset only with the server's name.
#
# DIRECTLY (inside the app container):
#   python scripts/seed.py --dir DIR --profile NAME
#                          [--reset | --reset-only | --dry-run]
#   python scripts/seed.py --dir DIR --reset-all
#   python scripts/seed.py --dir DIR --list
#   python scripts/seed.py --validate DIR       -- the package check, alone
# There is no default directory and no default profile: a seed names both,
# and the name is one of the sets of the directory.
#
# -----------------------------------------------------------------------------
# WHY THIS REPLACED THREE SCRIPTS
#
# seed.py (85 KB), seed_practices.py (133 KB + 53 KB of JSON + 7 scenario
# files) and seed_demo.py (17 KB) all seeded overlapping data, and the first
# two were DEAD: they imported app.modules.notifications (a module that no
# longer exists) and wrote a column of practices T-35 dropped. Neither could run at all.
#
# Worse than dead, they were WRONG IN THE SAME WAY: both wrote users and
# profiles with bare ORM, emitting zero outbox events. Comms therefore never
# learned about the seeded people -- notifications never arrive, the contact
# book is empty, "message the master" fails. seed_demo.py existed only to work
# around that, and its header said so.
#
# So this script keeps seed_demo's rule and drops everything else:
# EVERY USER AND PRACTICE IS CREATED THROUGH THE PATHS THE APPLICATION ITSELF
# USES, never by hand:
#   * users      -> auth.service.upsert_user_on_login    (identity snapshot)
#   * master cap -> core.events.sync_membership_delta    (snapshot + join)
#   * practices  -> practices.service.create_practice + update_practice
# Anything seeded by hand is invisible to half the product.
#
# -----------------------------------------------------------------------------
# PROFILES
#
# A profile is one JSON file -- a set -- in the directory of --dir. It
# describes WHAT to seed; this file describes HOW. Adding a demo means adding
# a JSON file to the brand's seeds package, not editing Python. Its form is
# what scripts/seed_package.py checks.
#
# DATES ARE RELATIVE, always: "day_offset": -9 means nine days before the run.
# An earlier design used absolute dates pinned to a show date and it was
# wrong -- a profile written for the 15th shows an empty screen on the 22nd,
# silently, because every practice has drifted into the past. Relative offsets
# mean any profile stays alive whenever it runs.
#
# Set NAMES are roles (demo, loadtest), not dates: the brand's package names
# a set by what it is for, and a scenario's version is the package's.
#
# -----------------------------------------------------------------------------
# LIVE ACCOUNTS ARE NEVER TOUCHED BY --reset
#
# Real Telegram accounts on the stand are few and reused. Synthetic students
# get six-digit ids (600001+); every real account is either five-digit (test
# bands) or a genuine ten-digit Telegram id. So --reset can decide what is
# ours with one comparison and no marker columns:
#
#     600000 < telegram_id < 700000   ->  seeded, safe to delete
#     anything else                    ->  a real person, never deleted
#
# A live master keeps their account, their role and their profile; only the
# practices and rows this script created are removed.
# =============================================================================

import argparse
import asyncio
import copy
import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

# -- sys.path bootstrap (same shape as set_role.py) --------------------------
_SCRIPTS_DIR = Path(__file__).resolve().parent
_BACKEND_DIR = _SCRIPTS_DIR.parent
for _p in (_SCRIPTS_DIR, _BACKEND_DIR):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

# BE-232: `--validate <dir>` is the machine's check of a seeds package, run
# in a one-off container of the new image with no network: it must not need
# the application -- no settings, no database. So it is handed over HERE,
# before the imports of the application below.
if __name__ == "__main__" and "--validate" in sys.argv[1:]:
    import seed_package

    sys.exit(seed_package.main(sys.argv[1:]))

from sqlalchemy import delete, select  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession  # noqa: E402

from app.core.database import dispose_engine, get_session_factory  # noqa: E402
from app.core.events import (  # noqa: E402
    GROUP_ADMINS,
    GROUP_MASTERS,
    sync_membership_delta,
)
from app.modules.auth.service import upsert_user_on_login  # noqa: E402
from app.modules.bookings.models import Booking  # noqa: E402
from app.modules.schools.models import (  # noqa: E402
    School,
    SchoolMember,
    SchoolMemberKind,
)
from app.modules.schools.service import (  # noqa: E402
    CAN_CREATE_SCHOOLS_KEY,
)

# The seed profile's FIELD name, deliberately a separate constant from
# CAN_CREATE_SCHOOLS_KEY above even though the two spell the same word: one
# is a key in a JSON file people edit by hand, the other is a key inside
# stored JSONB. Named once because both readers of it fail SILENTLY on a
# typo -- the demo curator would simply have no right, and the only symptom
# would be a dead button on the stand.
_PROFILE_FIELD_CAN_CREATE_SCHOOLS = "can_create_schools"
import seed_package  # noqa: E402
from seed_package import SYNTH_MAX, SYNTH_MIN  # noqa: E402

from app.modules.diary.models import Checkin, CheckType, Feedback  # noqa: E402
from app.modules.masters.models import MasterProfile  # noqa: E402
from app.modules.practices.models import (  # noqa: E402
    AudienceKind,
    Practice,
    PracticeStatus,
    PracticeType,
)
from app.modules.practices.schemas import (  # noqa: E402
    CreatePracticeRequest,
    UpdatePracticeRequest,
)
from app.modules.practices.service import (  # noqa: E402
    create_practice,
    update_practice,
)
from app.modules.users.models import User, UserRole  # noqa: E402
from app.modules.users.schemas import has_admin_home  # noqa: E402
from app.modules.users.service import (  # noqa: E402
    lock_user_row,
    refuse_last_admin_drop,
    take_admin_roster_lock,
)

# Synthetic students live in SYNTH_MIN..SYNTH_MAX (seed_package.py, where
# the package check refuses any other student) and nowhere else. See the
# header: this range is the ONLY thing --reset uses to tell seeded people
# from real ones.

# -- Console output (set_role.py palette) ------------------------------------
C = "\033[0;36m"
Y = "\033[1;33m"
G = "\033[0;32m"
R = "\033[0;31m"
N = "\033[0m"


def info(msg: str) -> None:
    print(f"{C}{msg}{N}")


def ok(msg: str) -> None:
    print(f"{G}{msg}{N}")


def warn(msg: str) -> None:
    print(f"{Y}{msg}{N}")


def err(msg: str) -> None:
    print(f"{R}{msg}{N}")


# ---------------------------------------------------------------------------
# Profile loading
# ---------------------------------------------------------------------------


def list_profiles(directory: Path) -> list[str]:
    """The sets of `directory`: its *.json files, by name."""
    return sorted(p.stem for p in directory.glob("*.json"))


def load_profile(directory: Path, name: str) -> dict:
    """The set NAME of `directory` -- one of list_profiles(), nothing else.
    The name comes from the command line, so it is matched against the files
    of the directory before any path is built from it: ``../x``, a name with
    a slash or one that is simply not there is refused (exit 1, with the
    list) and no file outside the directory is read."""
    available = list_profiles(directory)
    if name not in available:
        raise SystemExit(
            f"Profile '{name}' not found in {directory}.\n"
            f"Available: {', '.join(available) or 'none'}"
        )
    path = directory / f"{name}.json"
    return json.loads(path.read_text(encoding="utf-8"))


def at(day_offset: int, hour: int, minute: int = 0) -> datetime:
    """Relative offset -> an absolute UTC timestamp.

    Everything in a profile is expressed against the moment of the run, so a
    profile never expires (see the header). Minutes default to 0 because most
    practices start on the hour.
    """
    base = datetime.now(UTC) + timedelta(days=day_offset)
    return base.replace(hour=hour, minute=minute, second=0, microsecond=0)


# ---------------------------------------------------------------------------
# People
# ---------------------------------------------------------------------------


def _master_capability(profile: MasterProfile | None) -> bool:
    """A verified MasterProfile -- the comms-group reading (set_role.py)."""
    return (
        profile is not None
        and (profile.data or {}).get("account", {}).get("status") == "verified"
    )


def _verified_profile_data(fields: dict) -> dict:
    """Fresh verified MasterProfile.data, in masters/service._build_data's shape."""
    now_iso = datetime.now(UTC).isoformat()
    return {
        "account": {
            "status": "verified",
            "applied_at": now_iso,
            "verification": {
                "verified_at": now_iso,
                "verified_by": "cli_seed",
                "notes": "seeded via velo seed",
            },
            "rejections": [],
            # GT-15: founding schools is a right the admin grants, not a
            # consequence of being verified. Written explicitly here (unlike
            # the verify endpoint, which writes the key only when true)
            # because this literal spells out the whole account block, and a
            # reader comparing a seeded profile against a real one should
            # not have to wonder whether a missing key means anything.
            CAN_CREATE_SCHOOLS_KEY: bool(
                fields.get(_PROFILE_FIELD_CAN_CREATE_SCHOOLS, False)
            ),
        },
        "profile": {
            "display_name": fields["display_name"],
            "email": None,
            "phone": None,
            "bio": fields.get("bio"),
            "methods": fields.get("methods", []),
            "experience_years": fields.get("experience_years", 0),
        },
        "availability": {"is_accepting": True, "note": None},
        "settings": {
            "auto_confirm_bookings": True,
            "max_participants_default": 20,
        },
        "stats": {"total_practices": 0},
    }


def _admin_capability(user: User) -> bool:
    """role==admin OR the round-trip marker -- the comms-group reading."""
    return user.role == UserRole.ADMIN.value or has_admin_home(user.credentials)


def _set_role_master(user: User) -> None:
    """Role flip + clear a stale admin round-trip marker (set_role.py)."""
    user.role = UserRole.MASTER.value
    creds = copy.deepcopy(user.credentials or {})
    if (creds.get("role_switch") or {}).get("home_role"):
        creds.pop("role_switch", None)
        user.set_jsonb("credentials", creds)


async def ensure_user(
    session: AsyncSession,
    telegram_id: int,
    first_name: str,
    *,
    last_name: str | None = None,
) -> User:
    """Find-or-create, and for an EXISTING row change nothing.

    A real account that logged in before the seed already carries its true
    name and avatar from Telegram. Re-running the login upsert here would
    overwrite them with our stubs, so an existing user is returned untouched.
    """
    user = (
        await session.execute(
            select(User).where(User.telegram_id == telegram_id)
        )
    ).scalar_one_or_none()
    if user is not None:
        return user
    return await upsert_user_on_login(
        {
            "id": telegram_id,
            "first_name": first_name,
            "last_name": last_name,
            "username": None,
            "language_code": "ru",
        },
        session,
    )


async def ensure_master(
    session: AsyncSession, spec: dict
) -> User:
    """A verified master, through the same delta the app uses.

    Handles the three states a stand account can be in: absent, present but
    never a master, and present with an unverified profile (someone applied
    through the UI before the seed ran). The third case is re-verified in
    place rather than rejected -- a pending application on the demo master
    would leave every seeded practice unpublishable.

    BE-202: the flip to master is the admin drop for a holder whose role is
    not master yet, so the admin roster lock is taken first -- before the
    user's row; seed_profile touches the session first here -- and the last
    holder is refused: the exception rolls back the whole seed run (LOCK
    ORDER in app/modules/users/service.py).
    """
    await take_admin_roster_lock(session)
    user = await ensure_user(
        session, spec["telegram_id"], spec["display_name"]
    )
    await session.flush()
    # BE-85: take the users row FOR NO KEY UPDATE (and refresh it) before
    # the profile and before _set_role_master rewrites credentials -- the
    # users -> master_profiles order of users/service.py (ROW LOCK ON users).
    await lock_user_row(session, user.id)

    profile = await session.get(MasterProfile, user.id)
    had_master = _master_capability(profile)
    # BE-172: admin capability BEFORE _set_role_master -- on a reused live
    # account that is an admin (or switched away from admin), the flip to
    # master clears the round-trip marker, and that IS the admin drop: it
    # leaves group:admins and the support roster, as in make_master.
    had_admin = _admin_capability(user)
    # BE-202: _set_role_master below runs only for a role that is not
    # master yet, and then clears the marker -- the drop, for a holder.
    if had_admin and user.role != UserRole.MASTER.value:
        await refuse_last_admin_drop(session, user)

    if profile is None:
        session.add(
            MasterProfile(user_id=user.id, data=_verified_profile_data(spec))
        )
    else:
        # An existing profile, which on a reused stand account is the norm.
        # Two things are fixed here and nothing else:
        #
        # 1. status -> verified, when it is not already. A pending
        #    application on the demo master would make every seeded practice
        #    unpublishable.
        # 2. THE METHODS THE PROFILE ASKS FOR ARE MERGED IN. This is not
        #    cosmetic: create_practice runs _assert_master_confirmed_taxonomy
        #    (practices/service.py:609), which refuses any direction/style the
        #    master has not confirmed. Without this merge the seed silently
        #    depends on whatever the person happened to type into their
        #    profile earlier -- and fails with "style 'presence' for direction
        #    'meditation' is not among your confirmed methods".
        #
        # 3. THE RIGHT TO FOUND SCHOOLS IS GRANTED WHEN THE PROFILE ASKS FOR
        #    IT (GT-15). Needed for the same reason as (2): the stand's demo
        #    curator has to be able to press "create a school" on camera, and
        #    on a REUSED account this branch runs instead of the fresh-profile
        #    literal -- so a flag written only there would silently never
        #    appear. GRANT-ONLY, exactly like the methods merge above and for
        #    the same reason: a seed profile that says nothing about the right
        #    must not take away a right a real admin granted this person.
        #
        # MERGED, not replaced: this is a real person's profile. Methods they
        # added themselves stay; the profile only guarantees that what it is
        # about to seed is confirmed.
        data = copy.deepcopy(profile.data or {})
        acct = data.setdefault("account", {})
        if not had_master:
            acct["status"] = "verified"
            # ASSIGNED, not setdefault-ed: a pending/rejected/withdrawn
            # profile carries an explicit "verification": None and a
            # suspended one the block of an EARLIER verification -- setdefault
            # kept both. The same fix as make_master (BE-104 delivery 2).
            acct["verification"] = {
                "verified_at": datetime.now(UTC).isoformat(),
                "verified_by": "cli_seed",
                "notes": "re-verified via velo seed",
            }
            data.setdefault("availability", {})["is_accepting"] = True

        if spec.get(_PROFILE_FIELD_CAN_CREATE_SCHOOLS) and not acct.get(
            CAN_CREATE_SCHOOLS_KEY
        ):
            acct[CAN_CREATE_SCHOOLS_KEY] = True
            info("  can_create_schools granted on existing profile")

        prof = data.setdefault("profile", {})
        existing_methods = list(prof.get("methods") or [])
        added = [
            m for m in spec.get("methods", []) if m not in existing_methods
        ]
        if added:
            prof["methods"] = existing_methods + added
            info(f"  methods added to existing profile: {', '.join(added)}")
        profile.set_jsonb("data", data)

    if user.role != UserRole.MASTER.value:
        _set_role_master(user)

    # snapshot + masters.join on ADD, silence when already a master
    await sync_membership_delta(
        session, user, group_key=GROUP_MASTERS, had=had_master, has=True
    )
    # the admin drop, when the flip above took the capability; silence
    # otherwise (a plain account, or a master already)
    await sync_membership_delta(
        session,
        user,
        group_key=GROUP_ADMINS,
        had=had_admin,
        has=_admin_capability(user),
    )
    return user


# ---------------------------------------------------------------------------
# Practices
# ---------------------------------------------------------------------------


async def ensure_practice(
    session: AsyncSession,
    master: User,
    spec: dict,
    schools: dict[str, School] | None = None,
) -> Practice | None:
    """Create one practice in the state the profile asks for.

    Idempotent by title within this master: re-running the seed does not
    duplicate. Titles carry the "[seed]" prefix from the profile, which is
    also what --reset matches on.

    THE STATE LADDER, and why 'completed' skips publication:
      draft      -> created and left alone. No meeting exists, which is
                    the point: the master can publish it by hand during a demo
                    and walk the real create-meeting -> check-in -> join flow.
      scheduled  -> created, then published through update_practice, which
                    asks for a meeting: the running app makes a real one on
                    the instance's stream service.
      completed  -> created, then moved to completed DIRECTLY, without ever
                    passing through publication. These exist to fill history,
                    reviews and attendance; nobody joins a practice that
                    already happened, so a real meeting for each of them
                    would only litter the service -- and every --reset would
                    litter it again.
    """
    title = spec["title"]
    existing = (
        await session.execute(
            select(Practice).where(
                Practice.master_id == master.id,
                Practice.title == title,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing

    scheduled_at = at(
        spec["day_offset"], spec.get("hour", 10), spec.get("minute", 0)
    )
    state = spec.get("state", "scheduled")
    now = datetime.now(UTC)

    if state != "completed" and scheduled_at <= now:
        raise SystemExit(
            f"Profile error: '{title}' is state={state} but its day_offset "
            f"puts it at {scheduled_at:%Y-%m-%d %H:%M} UTC, which is already "
            f"past. Only state=completed may sit in the past."
        )

    # CreatePracticeRequest refuses a past scheduled_at (schemas.py:297) -- a
    # correct rule for the API, and one a seed of HISTORY cannot satisfy. So a
    # completed practice is created at a placeholder far in the future, passes
    # validation like any other, and is then moved back to where the profile
    # wants it. Going through the service still buys what it is here for:
    # taxonomy confirmation, audience wiring and the dedup window.
    #
    # The placeholder is derived from the real date (+400 days) rather than
    # being a constant, so two completed practices never collide inside the
    # service's create-dedup window.
    create_at = (
        scheduled_at + timedelta(days=400) if state == "completed"
        else scheduled_at
    )

    # P5/GT-12: a practice may be aimed at a school. The profile
    # names the SCHOOL, not a UUID -- nothing in a profile is a UUID, people
    # and schools are all referred to by their own keys and names, and a seed
    # that demanded ids could not be written by hand.
    audience_spec = spec.get("audience") or {}
    school_name = audience_spec.get("school")
    audience_kwargs: dict = {}
    if school_name:
        # KeyError on an unknown name, exactly as a bad "master" key raises
        # today -- a profile typo should fail loudly, not seed a practice
        # nobody can see. Same posture the schools section already
        # takes with its people keys.
        school = (schools or {})[school_name]
        audience_kwargs = {
            "audience_kind": AudienceKind.SCHOOLS,
            # BE-74: the practice is created IN the school and belongs to
            # it; 'schools' then means that school's students.
            "school_id": school.id,
        }
        # BE-368: a «Личная» belongs to the school too, but its audience is
        # its addressee and is never chosen (the schema refuses another).
        if spec.get("practice_type") == PracticeType.ONE_ON_ONE.value:
            audience_kwargs = {"school_id": school.id}
    # BE-368: the addressee of a «Личная» -- checked against the profile
    # before anything is written (check_one_on_one_specs), resolved here.
    if spec.get("practice_type") == PracticeType.ONE_ON_ONE.value:
        audience_kwargs["addressee_user_id"] = spec["addressee_user"].id

    body = CreatePracticeRequest(
        practice_type=spec.get("practice_type", "live"),
        title=title,
        description=spec.get("description"),
        # BE-106: the two practice blocks the demo profiles carry; a profile
        # without them leaves None, the same as a master who skips them.
        what_to_prepare=spec.get("what_to_prepare"),
        contraindications=spec.get("contraindications"),
        scheduled_at=create_at,
        duration_minutes=spec["duration_minutes"],
        timezone=spec.get("timezone", "Europe/Moscow"),
        direction=spec["direction"],
        style=spec.get("style"),
        difficulty=spec.get("difficulty", "beginner"),
        max_participants=spec.get("max_participants"),
        is_free=spec.get("is_free", True),
        price_cents=spec.get("price_cents", 0),
        **audience_kwargs,
    )
    practice, _deduped = await create_practice(master, body, session)
    await session.flush()

    if state == "scheduled":
        await update_practice(
            practice.id,
            master,
            UpdatePracticeRequest(status="scheduled"),
            session,
        )
    elif state == "completed":
        # Back to the real date, and straight to completed without ever
        # publishing -- see the docstring for why no meeting is made.
        practice.scheduled_at = scheduled_at
        practice.status = PracticeStatus.COMPLETED.value
    await session.flush()
    return practice


# ---------------------------------------------------------------------------
# Bookings, check-ins, feedback
# ---------------------------------------------------------------------------


async def ensure_booking(
    session: AsyncSession,
    practice: Practice,
    student: User,
    status: str,
) -> Booking:
    """A booking written directly, and deliberately so.

    The booking SERVICE charges a wallet, writes three ledger rows and holds
    a row lock -- correct for a real booking, wrong for seeding history that
    is supposed to already exist. Money is not what any demo screen reads
    here; attendance, check-ins and reviews are, and those hang off the
    booking row itself.
    """
    booking = (
        await session.execute(
            select(Booking).where(
                Booking.practice_id == practice.id,
                Booking.user_id == student.id,
            )
        )
    ).scalar_one_or_none()
    if booking is not None:
        return booking
    booking = Booking(
        practice_id=practice.id,
        user_id=student.id,
        status=status,
    )
    session.add(booking)
    await session.flush()
    return booking


async def ensure_checkin(
    session: AsyncSession,
    booking: Booking,
    mood: int,
    comment: str | None,
    check_type: str,
) -> None:
    """One check-in. Unique per (booking, check_type), so a booking can
    carry both the pre- and the post-practice one -- which is what the
    master's screens show side by side."""
    exists = (
        await session.execute(
            select(Checkin.id).where(
                Checkin.booking_id == booking.id,
                Checkin.check_type == check_type,
            )
        )
    ).first()
    if exists:
        return
    session.add(
        Checkin(
            practice_id=booking.practice_id,
            user_id=booking.user_id,
            booking_id=booking.id,
            mood=mood,
            comment=comment,
            check_type=check_type,
        )
    )


async def ensure_feedback(
    session: AsyncSession,
    booking: Booking,
    rating: int,
    comment: str | None,
) -> None:
    """One review. Unique per (practice, user).

    Only feedback on the master's COMPLETED practices reaches «Отзывы» and
    «Ключевые отзывы» (masters/reviews_service.py), and only a rating <= 4
    (ATTENTION_RATING_MAX, BE-77) puts a student into «Требуют внимания»
    (students_service.py). A profile
    that wants both blocks populated must therefore seed both high and low
    ratings on completed practices -- there is no other way to light them up.
    """
    exists = (
        await session.execute(
            select(Feedback.id).where(
                Feedback.practice_id == booking.practice_id,
                Feedback.user_id == booking.user_id,
            )
        )
    ).first()
    if exists:
        return
    session.add(
        Feedback(
            practice_id=booking.practice_id,
            user_id=booking.user_id,
            booking_id=booking.id,
            rating=rating,
            comment=comment,
        )
    )


# ---------------------------------------------------------------------------
# Reset
# ---------------------------------------------------------------------------


async def reset_seed_data(session: AsyncSession, profile: dict) -> dict:
    """Remove what the seed created -- and nothing else.

    THE ONE RULE THIS FILE PROTECTS: live accounts survive. Real Telegram
    accounts on the stand are few and reused, so deleting one costs a person
    their history and their role. Synthetic students carry six-digit ids
    (SYNTH_MIN..SYNTH_MAX) and are the only users ever deleted here; a live
    master keeps their account, their MASTER role and their profile, and
    loses only the practices this script made for them.

    Practices are matched by title prefix, not by a marker column: the
    profile owns the prefix, so a demo can be wiped without touching a
    practice somebody created by hand on the same stand.

    Schools follow the same principle for the same reason, and they
    NEED it: a school whose curator is a live master matches neither rule
    above -- not the prefix (a school has no title) and not the synthetic id
    range (its owner is a real person) -- so without this step it would
    survive --reset and the next run would hit 409 school_name_taken
    on its own name.

    They are matched by (curator_user_id, name), not by name alone and not
    by curator alone. Name alone would reach into another curator's
    identically-named school -- names are unique only WITHIN a curator
    (I-7). Curator alone would delete a school somebody built on the stand
    by hand, which is the same mistake as deleting a live account.
    """
    prefix = profile.get("title_prefix", "[seed]")
    counts = {"practices": 0, "students": 0, "schools": 0}

    practice_ids = list(
        (
            await session.execute(
                select(Practice.id).where(Practice.title.startswith(prefix))
            )
        ).scalars()
    )
    if practice_ids:
        # Bookings cascade to check-ins and feedback (ondelete=CASCADE on
        # booking_id), so deleting the practices is enough -- but bookings
        # are removed explicitly first so the count is honest and the order
        # does not depend on FK configuration staying as it is today.
        await session.execute(
            delete(Booking).where(Booking.practice_id.in_(practice_ids))
        )
        await session.execute(
            delete(Practice).where(Practice.id.in_(practice_ids))
        )
        counts["practices"] = len(practice_ids)

    for spec in profile.get("schools", []):
        curator_spec = next(
            (
                m
                for m in profile.get("masters", [])
                if m["key"] == spec["curator"]
            ),
            None,
        )
        if curator_spec is None:
            continue
        school_ids = list(
            (
                await session.execute(
                    select(School.id)
                    .join(User, User.id == School.curator_user_id)
                    .where(
                        User.telegram_id == curator_spec["telegram_id"],
                        School.name == spec["name"],
                    )
                )
            ).scalars()
        )
        if school_ids:
            # Memberships, invites and any pending transfer cascade off the
            # school (ON DELETE CASCADE on every FK), so one delete is
            # enough -- and the members themselves are untouched, which is
            # the point: a live master loses their school, not their
            # account.
            await session.execute(
                delete(School).where(School.id.in_(school_ids))
            )
            counts["schools"] += len(school_ids)

    synth_ids = list(
        (
            await session.execute(
                select(User.id).where(
                    User.telegram_id >= SYNTH_MIN,
                    User.telegram_id <= SYNTH_MAX,
                )
            )
        ).scalars()
    )
    if synth_ids:
        await session.execute(delete(User).where(User.id.in_(synth_ids)))
        counts["students"] = len(synth_ids)

    await session.flush()
    return counts


async def ensure_school(
    session: AsyncSession,
    curator: User,
    spec: dict,
    people: dict[str, User],
) -> School:
    """A school with its roster, idempotent across runs.

    Matched by (curator_user_id, name) -- the same pair the table's UNIQUE
    index uses -- so a second run finds the school instead of colliding with
    a 409 on the name.

    Members are written as plain rows rather than through the invite/join
    endpoints: joining needs a token and an HTTP request, and a seed that
    spoke HTTP to itself would be a second, worse copy of the app. The row
    is the same row join would write; what the seed skips is the ceremony
    of getting there.

    The curator is NOT given a membership row (I-2): ownership lives in
    school.curator_user_id and nowhere else, and a row here would
    make every counter in the product disagree with itself.
    """
    school = (
        await session.execute(
            select(School).where(
                School.curator_user_id == curator.id,
                School.name == spec["name"],
            )
        )
    ).scalar_one_or_none()

    if school is None:
        school = School(
            curator_user_id=curator.id,
            name=spec["name"],
            description=spec.get("description"),
        )
        session.add(school)
        await session.flush()

    existing = set(
        (
            await session.execute(
                select(SchoolMember.user_id).where(
                    SchoolMember.school_id == school.id
                )
            )
        )
        .scalars()
        .all()
    )

    for key in spec.get("masters", []):
        member = people[key]
        if member.id == curator.id or member.id in existing:
            continue
        session.add(
            SchoolMember(
                school_id=school.id,
                user_id=member.id,
                kind=SchoolMemberKind.MASTER.value,
            )
        )
        existing.add(member.id)

    for key in spec.get("students", []):
        member = people[key]
        if member.id == curator.id or member.id in existing:
            continue
        session.add(
            SchoolMember(
                school_id=school.id,
                user_id=member.id,
                kind=SchoolMemberKind.STUDENT.value,
            )
        )
        existing.add(member.id)

    await session.flush()
    return school


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------


def check_one_on_one_specs(profile: dict) -> None:
    """BE-368: stop before a row is written when a «Личная» of the profile
    has no addressee of the set's «Мои ученики» -- the rule of the package
    check (seed_package.one_on_one_problems, its one copy): the service
    would refuse the addressee halfway through."""
    problems = seed_package.one_on_one_problems(
        profile.get("title_prefix", "profile"), profile,
    )
    if problems:
        raise SystemExit("Profile error: " + "; ".join(problems))


async def seed_profile(
    session: AsyncSession, profile: dict, *, dry_run: bool
) -> dict:
    """Walk the profile top to bottom and report what was made."""
    stats = {
        "masters": 0,
        "students": 0,
        "practices": 0,
        "bookings": 0,
        "checkins": 0,
        "feedbacks": 0,
        "schools": 0,
    }
    prefix = profile.get("title_prefix", "[seed]")
    check_one_on_one_specs(profile)

    if dry_run:
        info("DRY RUN -- nothing is written")
        for m in profile.get("masters", []):
            print(f"  master  {m['telegram_id']}  {m['display_name']}")
        for s in profile.get("students", []):
            print(f"  student {s['telegram_id']}  {s['first_name']}")
        for p in profile.get("practices", []):
            when = at(p["day_offset"], p.get("hour", 10), p.get("minute", 0))
            print(
                f"  practice [{p.get('state', 'scheduled'):9}] "
                f"{when:%Y-%m-%d %H:%M}  {p['duration_minutes']:>3} min  "
                f"{prefix} {p['title']}"
                + (
                    f"  -> школа «{p['audience']['school']}»"
                    if (p.get("audience") or {}).get("school")
                    else ""
                )
            )
        # A dry run that stays silent about a section it would write is a
        # dry run that lies, and the person reading it has no other way to
        # find out.
        for g in profile.get("schools", []):
            print(
                f"  school  {g['name']}  "
                f"curator={g['curator']}  "
                f"masters={len(g.get('masters', []))}  "
                f"students={len(g.get('students', []))}"
            )
        return stats

    # -- masters --
    masters: dict[str, User] = {}
    for spec in profile.get("masters", []):
        master = await ensure_master(session, spec)
        masters[spec["key"]] = master
        stats["masters"] += 1
        ok(f"master  {spec['telegram_id']}  {spec['display_name']}")

    # -- students --
    students: dict[str, User] = {}
    for spec in profile.get("students", []):
        student = await ensure_user(
            session, spec["telegram_id"], spec["first_name"]
        )
        students[spec["key"]] = student
        stats["students"] += 1
    await session.flush()
    ok(f"students {stats['students']}")

    # -- schools, built from the people above --
    # BEFORE practices, not after: a practice may target a school
    # ("audience": {"school": ...}), and create_practice validates
    # that the school exists and that this master belongs to it. Schools
    # need only the masters and students created above, so moving the
    # section up costs nothing and removes an ordering trap.
    #
    # One namespace for the roster keys: a school is assembled out of the
    # masters and students the profile already declares, so nobody is
    # invented here and a typo in a key fails loudly (KeyError), exactly as
    # it does for a practice's "master".
    people: dict[str, User] = {**masters, **students}
    schools: dict[str, School] = {}
    for spec in profile.get("schools", []):
        curator = masters[spec["curator"]]
        school = await ensure_school(session, curator, spec, people)
        schools[spec["name"]] = school
        stats["schools"] += 1
        ok(f"school   {spec['name']}")

    # -- practices, and everything hanging off them --
    # BE-368: every «Личная» after the rest -- its addressee must already be
    # on the master's «Мои ученики» (an attended booking of a completed
    # practice of his, seeded above it), which the service checks.
    ordered = sorted(
        profile.get("practices", []),
        key=lambda p: p.get("practice_type") == PracticeType.ONE_ON_ONE.value,
    )
    for spec in ordered:
        master = masters[spec["master"]]
        spec = {**spec, "title": f"{prefix} {spec['title']}"}
        if spec.get("practice_type") == PracticeType.ONE_ON_ONE.value:
            spec["addressee_user"] = students[spec["addressee"]]
        practice = await ensure_practice(session, master, spec, schools)
        if practice is None:
            continue
        stats["practices"] += 1

        for att in spec.get("attendees", []):
            student = students[att["student"]]
            booking = await ensure_booking(
                session, practice, student, att["booking_status"]
            )
            stats["bookings"] += 1

            for ci in att.get("checkins", []):
                await ensure_checkin(
                    session,
                    booking,
                    ci["mood"],
                    ci.get("comment"),
                    ci.get("type", CheckType.PRE.value),
                )
                stats["checkins"] += 1

            if "feedback" in att:
                await ensure_feedback(
                    session,
                    booking,
                    att["feedback"]["rating"],
                    att["feedback"].get("comment"),
                )
                stats["feedbacks"] += 1

        ok(
            f"practice [{spec.get('state', 'scheduled'):9}] "
            f"{spec['title']}"
        )

    return stats


def _warn_comms_projection_diverged(removed_users: int) -> None:
    """Said after --reset, never acted on (BE-86).

    --reset deletes seeded users and the comms protocol has no deletion
    event, so comms' address book still holds them: the projection has
    diverged. Realigning it is comms' own work (its projection, its
    database): velo has no verb for it, so this only says that the two
    have diverged. Silent when the reset removed no user: then nothing
    diverged, and a warning would be a false alarm.
    """
    if removed_users <= 0:
        return
    warn(
        f"comms: the reset removed {removed_users} users that comms still "
        "lists -- its "
        "projection now diverges from velo."
    )
    warn(
        "  velo cannot realign it: comms has no deletion event, and the "
        "projection is comms' own data -- only comms can rebuild it."
    )


async def reset_all_profiles(
    session: AsyncSession, directory: Path
) -> dict[str, dict]:
    """--reset-all: reset_seed_data for EVERY profile, in one transaction.

    No second cleanup logic -- each profile's own reset_seed_data, in
    list_profiles() order, so the rule "live accounts survive" is the one
    already written there. Profiles that share a school (the same curator +
    name pair) are fine in one transaction: the first reset deletes the
    school, the second finds nothing and counts 0. Synthetic students are
    matched by id range, not by profile, so they too go on the first
    profile and count 0 after it. The caller commits.
    """
    return {
        name: await reset_seed_data(session, load_profile(directory, name))
        for name in list_profiles(directory)
    }


async def main_async(args: argparse.Namespace) -> int:
    directory: Path = args.dir
    if args.list:
        names = list_profiles(directory)
        if not names:
            warn(f"No profiles in {directory}")
            return 1
        info("Available profiles:")
        for n in names:
            data = load_profile(directory, n)
            print(f"  {n:12}  {data.get('description', '')}")
        return 0

    if args.reset_all:
        # BE-106 item 3: wipe what every profile seeded and stop. comms is
        # NOT touched here, and velo has no verb that realigns it (see
        # _warn_comms_projection_diverged).
        session_factory = get_session_factory()
        try:
            async with session_factory() as session:
                per_profile = await reset_all_profiles(session, directory)
                await session.commit()
        finally:
            await dispose_engine()
        totals = {"practices": 0, "schools": 0, "students": 0}
        for name, counts in per_profile.items():
            info(
                f"  {name}: {counts['practices']} practices, "
                f"{counts['schools']} schools, "
                f"{counts['students']} synthetic students"
            )
            for key in totals:
                totals[key] += counts[key]
        warn(
            f"reset-all ({len(per_profile)} profiles): removed "
            f"{totals['practices']} practices, {totals['schools']} "
            f"schools, {totals['students']} synthetic students "
            f"(live accounts untouched)"
        )
        _warn_comms_projection_diverged(totals["students"])
        return 0

    profile = load_profile(directory, args.profile)
    info(f"Profile: {args.profile} -- {profile.get('description', '')}")

    session_factory = get_session_factory()
    try:
        async with session_factory() as session:
            removed_users = 0
            if args.reset:
                counts = await reset_seed_data(session, profile)
                removed_users = counts["students"]
                warn(
                    f"reset: removed {counts['practices']} practices, "
                    f"{counts['schools']} schools, "
                    f"{counts['students']} synthetic students "
                    f"(live accounts untouched)"
                )
                await session.commit()

            if args.reset_only:
                _warn_comms_projection_diverged(removed_users)
                return 0

            async with session_factory() as session2:
                stats = await seed_profile(
                    session2, profile, dry_run=args.dry_run
                )
                if not args.dry_run:
                    await session2.commit()

        if not args.dry_run:
            ok(
                "seeded: "
                + ", ".join(f"{v} {k}" for k, v in stats.items() if v)
            )
        if args.reset:
            _warn_comms_projection_diverged(removed_users)
        return 0
    finally:
        await dispose_engine()


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """The arguments, checked before the database is touched. Every run
    names the directory of its sets (--dir, no default); a seed and the two
    resets of one profile name it (--profile, no default); --reset-all and
    --list stand alone. (--validate never reaches here: it is handed to
    seed_package.py before the application is imported.)"""
    parser = argparse.ArgumentParser(
        description="Seed the stand from a profile (test contour only)."
    )
    parser.add_argument(
        "--dir",
        type=Path,
        default=None,
        help=(
            "the directory of the sets: /srv/seeds, the brand's seeds package"
        ),
    )
    parser.add_argument(
        "--profile",
        default=None,
        help="profile name: a set of --dir without .json",
    )
    parser.add_argument(
        "--reset",
        action="store_true",
        help="remove previously seeded data first (live accounts survive)",
    )
    parser.add_argument(
        "--reset-only",
        action="store_true",
        help="remove seeded data and stop, without seeding again",
    )
    parser.add_argument(
        "--reset-all",
        action="store_true",
        help=(
            "remove the data of EVERY profile of --dir and stop "
            "(live accounts survive; comms is not touched)"
        ),
    )
    parser.add_argument(
        "--list", action="store_true", help="list available profiles"
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="print the plan without writing anything",
    )
    args = parser.parse_args(argv)
    if args.dir is None:
        parser.error(
            "name the directory of the sets: --dir DIR (there is no default)"
        )
    one_profile = args.profile is not None
    if args.reset_all and (
        args.reset or args.reset_only or args.dry_run or one_profile
    ):
        # --dry-run must never reach a delete; --reset/--reset-only and
        # --profile name one profile and would make "all" ambiguous.
        parser.error(
            "--reset-all stands alone "
            "(no --profile, --reset, --reset-only, --dry-run)"
        )
    if args.dry_run and (args.reset or args.reset_only):
        # BE-429: the reset deletes and commits before the plan is printed.
        parser.error("--dry-run writes nothing: no --reset, no --reset-only")
    if args.list and one_profile:
        parser.error("--list stands alone (no --profile)")
    if not (args.reset_all or args.list or one_profile):
        parser.error("name the profile: --profile NAME (there is no default)")
    if args.reset_only:
        args.reset = True
    return args


def main() -> int:
    args = _parse_args()
    if not args.dir.is_dir():
        # The slot `seeds` mounts nothing when the passport names no
        # package: /srv/seeds is then simply not there (BE-232).
        err(
            f"No directory of sets at {args.dir} -- for /srv/seeds: the "
            "instance's passport names no seeds package."
        )
        return 1
    return asyncio.run(main_async(args))


if __name__ == "__main__":
    sys.exit(main())
