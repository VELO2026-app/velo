# =============================================================================
# VELO Backend -- who and what uses a direction or a style (BE-254, BE-261)
# =============================================================================
#
# A MASTER'S METHODS are strings (data.profile.methods): "<direction>" or
# "<direction> — <style>", each part the catalog's VALUE or its LABEL -- both
# are stored (practices/service.py _assert_master_confirmed_taxonomy). Here
# a master is OF a direction when any of his methods names it, alone or with
# a style; he is of a style when a method names the pair.
#
# A PRIVATE direction (master_id) is its master's alone: another master's
# method with the same label is not of it.
#
# The filter of the masters list (master_of_direction) and the counters of the
# catalog (count_masters, count_practices) read the same expressions, so the
# number in the catalog is the number the list shows.
# =============================================================================

from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    Text,
    and_,
    case,
    column,
    func,
    literal_column,
    or_,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service import _METHOD_LABEL_SEP as METHOD_LABEL_SEP
from app.modules.practices.taxonomy_models import TaxonomyDirection, TaxonomyStyle

# Not a session held or planned in a direction.
_NOT_COUNTED = (
    PracticeStatus.DRAFT.value,
    PracticeStatus.DELETED.value,
    PracticeStatus.CANCELLED.value,
)


def method_entries(stored: ColumnElement):
    """The strings of a stored list of methods, one row each; what is not a
    list has none. A function in FROM sees the tables before it without the
    word LATERAL."""
    entries = case(
        (func.jsonb_typeof(stored) == "array", stored),
        else_=literal_column("'[]'::jsonb"),
    )
    return (
        func.jsonb_array_elements_text(entries)
        .table_valued(column("entry", Text))
        .render_derived(name="method")
    )


def _methods():
    """The methods of the MasterProfile of the query."""
    return method_entries(MasterProfile.data["profile"]["methods"])


def _names_direction(entry: ColumnElement[str]) -> ColumnElement[bool]:
    return and_(
        func.split_part(entry, METHOD_LABEL_SEP, 1).in_(
            (TaxonomyDirection.value, TaxonomyDirection.label)
        ),
        or_(
            TaxonomyDirection.master_id.is_(None),
            TaxonomyDirection.master_id == MasterProfile.user_id,
        ),
    )


def _names_style(entry: ColumnElement[str]) -> ColumnElement[bool]:
    """The part after the FIRST separator, whole: a style's label may hold
    the separator itself."""
    at = func.strpos(entry, METHOD_LABEL_SEP)
    style = func.substr(entry, at + len(METHOD_LABEL_SEP))
    return and_(at > 0, style.in_((TaxonomyStyle.value, TaxonomyStyle.label)))


def master_of_direction(value: str) -> ColumnElement[bool]:
    """The MasterProfile of the query is of the direction `value`, hidden or
    not; nobody is of a value the catalog does not have."""
    method = _methods()
    return (
        select(TaxonomyDirection.id)
        .join(method, _names_direction(method.c.entry))
        .where(TaxonomyDirection.value == value)
        .correlate(MasterProfile)
        .exists()
    )


def practice_direction() -> ColumnElement[str]:
    return Practice.data["taxonomy"]["direction"].astext


async def count_practices(
    session: AsyncSession,
) -> dict[tuple[str | None, str | None], int]:
    """Sessions held or planned by (direction, style) values -- not the
    drafts, the deleted and the cancelled. A practice of a direction alone
    has the style None."""
    # A subquery: two bound copies of one JSON path are two expressions to
    # Postgres, and it groups by the one and refuses the other.
    of = (
        select(
            practice_direction().label("direction"),
            Practice.data["taxonomy"]["style"].astext.label("style"),
        )
        .where(Practice.status.notin_(_NOT_COUNTED))
        .subquery()
    )
    rows = (
        await session.execute(
            select(of.c.direction, of.c.style, func.count()).group_by(
                of.c.direction, of.c.style,
            )
        )
    ).all()
    return {(direction, of_style): count for direction, of_style, count in rows}


async def count_masters(
    session: AsyncSession,
) -> tuple[dict[UUID, int], dict[UUID, int]]:
    """Verified masters by direction id and by style id, each master once."""
    verified = MasterProfile.data["account"]["status"].astext == "verified"
    method = _methods()
    masters = func.count(func.distinct(MasterProfile.user_id))
    by_direction = (
        select(TaxonomyDirection.id, masters)
        .select_from(MasterProfile)
        .join(method, verified)
        .join(TaxonomyDirection, _names_direction(method.c.entry))
        .group_by(TaxonomyDirection.id)
    )
    by_style = (
        select(TaxonomyStyle.id, masters)
        .select_from(MasterProfile)
        .join(method, verified)
        .join(TaxonomyDirection, _names_direction(method.c.entry))
        .join(
            TaxonomyStyle,
            and_(
                TaxonomyStyle.direction_id == TaxonomyDirection.id,
                _names_style(method.c.entry),
            ),
        )
        .group_by(TaxonomyStyle.id)
    )
    directions = {key: n for key, n in (await session.execute(by_direction)).all()}
    styles = {key: n for key, n in (await session.execute(by_style)).all()}
    return directions, styles
