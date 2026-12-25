# =============================================================================
# VELO Backend -- a direction or a style gets another label (BE-428)
# =============================================================================
#
# A master's methods hold LABELS (usage.py: "<direction>" or
# "<direction> — <style>", each part a value or a label), so a label that
# changes in the catalog alone takes the method away from everybody who holds
# it: the check at a practice's creation, the counters and the filter of the
# masters compare with the label of now. The rename therefore rewrites the
# entries in the same transaction -- in data.profile.methods and in a PENDING
# method_change_request, of every profile whatever its status: an applicant is
# verified with the methods he applied with. A refused request is history and
# stays as it was; so does the audit.
#
# WHAT AN ENTRY MEANS. Labels are not unique, so an entry can name several
# rows. Of the directions its master sees (the global ones and his own
# private), those whose value or label is its first part; with a style, those
# of them that have the style, when any does. His own private direction wins
# over a global one. An entry that names, beside the renamed row, another one
# that stays under the old label is KEPT and the new one is added: he was
# confirmed for both and loses neither. An entry by value does not change.
#
# LOCKS: every row of practice_directions FOR UPDATE by id -> the master
# profiles FOR UPDATE by user_id -> the writes. All the directions, not the
# one renamed: a rename decides by the labels of its neighbours, and two at
# once could both take one free label. The profiles are in the order of
# payments/service.py lock_ledger_owners; nothing else is waited for after
# them.
# =============================================================================

import copy
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import ColumnElement, and_, case, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError, VeloError
from app.modules.admin.taxonomy.usage import METHOD_LABEL_SEP, method_entries
from app.modules.masters.models import MasterProfile
from app.modules.practices.taxonomy_models import TaxonomyDirection, TaxonomyStyle

# (entry, its master) -> None, or the new entry and whether the old one stays.
_Rename = Callable[[str, UUID], tuple[str, bool] | None]


@dataclass(frozen=True)
class Renamed:
    """What a rename did: the label of before, and how many masters' methods
    it rewrote -- the audit's words."""

    old_label: str
    masters: int


@dataclass(frozen=True)
class _Named:
    """A row of the catalog as it was before the rename."""

    id: UUID
    value: str
    label: str

    def named_by(self, text: str) -> bool:
        return text in (self.value, self.label)


@dataclass(frozen=True)
class _Direction(_Named):
    master_id: UUID | None
    styles: tuple[_Named, ...]

    def seen_by(self, master_id: UUID) -> bool:
        return self.master_id is None or self.master_id == master_id

    def styles_named(self, text: str) -> list[_Named]:
        return [style for style in self.styles if style.named_by(text)]


async def _lock_catalog(session: AsyncSession) -> dict[UUID, _Direction]:
    """Every direction with its styles, the directions held to the end of the
    transaction. The labels are the committed ones: the lock is waited for
    before they are read."""
    directions = (
        await session.execute(
            select(
                TaxonomyDirection.id,
                TaxonomyDirection.value,
                TaxonomyDirection.label,
                TaxonomyDirection.master_id,
            )
            .order_by(TaxonomyDirection.id)
            .with_for_update()
        )
    ).all()
    styles: dict[UUID, list[_Named]] = {}
    for style in (
        await session.execute(
            select(
                TaxonomyStyle.id,
                TaxonomyStyle.direction_id,
                TaxonomyStyle.value,
                TaxonomyStyle.label,
            )
        )
    ).all():
        styles.setdefault(style.direction_id, []).append(
            _Named(style.id, style.value, style.label)
        )
    return {
        row.id: _Direction(
            row.id, row.value, row.label, row.master_id,
            tuple(styles.get(row.id, ())),
        )
        for row in directions
    }


def _split(entry: str) -> tuple[str, str | None]:
    """The direction's part and the style's: at the FIRST separator, as
    _assert_master_confirmed_taxonomy reads it."""
    direction, separator, style = entry.partition(METHOD_LABEL_SEP)
    return direction, style if separator else None


def _directions_meant(
    entry: str, master_id: UUID, catalog: dict[UUID, _Direction],
) -> list[_Direction]:
    text, style = _split(entry)
    named = [
        d for d in catalog.values() if d.seen_by(master_id) and d.named_by(text)
    ]
    if style is not None:
        named = [d for d in named if d.styles_named(style)] or named
    return [d for d in named if d.master_id is not None] or named


def _rewritten(
    entries: list[str],
    renamed: list[tuple[str, bool] | None],
) -> list[str]:
    """`entries` with the new ones in place of the old, or beside those that
    are kept; nothing twice, the order as it was."""
    result: list[str] = []
    for entry, change in zip(entries, renamed, strict=True):
        if change is None:
            result.append(entry)
            continue
        new, keep = change
        result.extend([entry, new] if keep else [new])
    return list(dict.fromkeys(result))


def _of_direction(entry: ColumnElement[str], label: str) -> ColumnElement[bool]:
    return func.split_part(entry, METHOD_LABEL_SEP, 1) == label


def _of_style(entry: ColumnElement[str], label: str) -> ColumnElement[bool]:
    at = func.strpos(entry, METHOD_LABEL_SEP)
    return and_(at > 0, func.substr(entry, at + len(METHOD_LABEL_SEP)) == label)


async def _rewrite_methods(
    rename: _Rename,
    of: Callable[[ColumnElement[str], str], ColumnElement[bool]],
    old_label: str,
    session: AsyncSession,
) -> Renamed:
    """Apply `rename` to the profiles with an entry `of` the old label."""

    def _holds(stored: ColumnElement) -> ColumnElement[bool]:
        method = method_entries(stored)
        return (
            select(literal(1))
            .select_from(method)
            .where(of(method.c.entry, old_label))
            .correlate(MasterProfile)
            .exists()
        )

    request = MasterProfile.data["profile"]["method_change_request"]
    proposed = case(
        (request["status"].astext == "pending", request["proposed_methods"]),
    )
    # Taken in one statement: LockRows is above the Sort, so in the order of
    # user_id. A profile another transaction holds is checked again as that
    # one leaves it (an approval moves the request into the methods -- it
    # still matches).
    profiles = (
        await session.scalars(
            select(MasterProfile)
            .where(or_(
                _holds(MasterProfile.data["profile"]["methods"]), _holds(proposed),
            ))
            .order_by(MasterProfile.user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    changed = 0
    for profile in profiles:
        data = copy.deepcopy(profile.data)
        lists = [(data["profile"], "methods")]
        pending = data["profile"].get("method_change_request")
        if isinstance(pending, dict) and pending.get("status") == "pending":
            lists.append((pending, "proposed_methods"))
        for holder, key in lists:
            entries = holder.get(key)
            if not isinstance(entries, list):
                continue
            renamed = [rename(entry, profile.user_id) for entry in entries]
            if any(renamed):
                holder[key] = _rewritten(entries, renamed)
        if data != profile.data:
            profile.set_jsonb("data", data)
            changed += 1
    return Renamed(old_label, changed)


def _refuse_taken(label: str, neighbours: Iterable[_Named]) -> None:
    """A neighbour's VALUE is as taken as its label: an entry may hold either,
    and would name both rows."""
    if any(other.named_by(label) for other in neighbours):
        raise ConflictError(
            f"The label '{label}' is taken", code="taxonomy_label_taken",
        )


async def rename_direction(
    direction_id: UUID, label: str, session: AsyncSession,
) -> Renamed | None:
    """Rewrite the methods for a direction that gets `label`; the caller
    writes the row itself, read again under the lock taken here. None -- the
    label is the one it has, no profile is read.

    Raises:
        VeloError: 422 taxonomy_label_separator -- a label with the separator
            inside: an entry is cut at the first one, so nobody would be
            confirmed for the direction.
        ConflictError: taxonomy_label_taken -- another direction seen beside
            this one has it as its label or its value, and their masters
            would become one crowd.
    """
    catalog = await _lock_catalog(session)
    renamed = catalog[direction_id]
    if label == renamed.label:
        return None
    if METHOD_LABEL_SEP in label:
        raise VeloError(
            f"A direction's label cannot hold '{METHOD_LABEL_SEP}'",
            code="taxonomy_label_separator",
            status_code=422,
        )
    _refuse_taken(
        label,
        (
            d for d in catalog.values()
            if d.id != direction_id and d.master_id in (None, renamed.master_id)
        ),
    )

    def _rename(entry: str, master_id: UUID) -> tuple[str, bool] | None:
        text, style = _split(entry)
        if text != renamed.label or text == renamed.value:
            return None
        meant = _directions_meant(entry, master_id, catalog)
        if renamed not in meant:
            return None
        new = label if style is None else f"{label}{METHOD_LABEL_SEP}{style}"
        return new, len(meant) > 1

    return await _rewrite_methods(_rename, _of_direction, renamed.label, session)


async def rename_style(
    style_id: UUID, direction_id: UUID, label: str, session: AsyncSession,
) -> Renamed | None:
    """rename_direction for a style of `direction_id`. Its label may hold the
    separator: everything after the first one is the style.

    Raises:
        ConflictError: taxonomy_label_taken -- another style of the direction
            has it as its label or its value.
    """
    catalog = await _lock_catalog(session)
    direction = catalog[direction_id]
    renamed = next(s for s in direction.styles if s.id == style_id)
    if label == renamed.label:
        return None
    _refuse_taken(label, (s for s in direction.styles if s.id != style_id))

    def _rename(entry: str, master_id: UUID) -> tuple[str, bool] | None:
        text, style = _split(entry)
        if style != renamed.label or style == renamed.value:
            return None
        meant = _directions_meant(entry, master_id, catalog)
        if direction not in meant:
            return None
        others = [
            s for d in meant for s in d.styles_named(style) if s != renamed
        ]
        return f"{text}{METHOD_LABEL_SEP}{label}", bool(others)

    return await _rewrite_methods(_rename, _of_style, renamed.label, session)
