# =============================================================================
# VELO Backend -- Tests: one catalog of directions and styles (BE-303)
# =============================================================================
#
# practices/service.py _validate_taxonomy / _validate_style_choice check a
# practice's direction and style against the ACTIVE catalog
# (practice_directions / practice_styles) alone. The copies that stood in
# core/config.py (practice_allowed_directions,
# practice_allowed_styles_by_direction) and the PracticeDirection enum are
# gone; a read of the catalog that fails is an error, not a "no".
# Every change to the catalog here is inside the test's own transaction and
# rolled back -- the seeded catalog other tests read is untouched.
# =============================================================================
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import BadRequestError
from app.modules.practices import models as practice_models
from app.modules.practices import service as practice_service
from app.modules.practices.taxonomy_models import TaxonomyDirection, TaxonomyStyle


def test_the_copies_in_the_code_are_gone() -> None:
    fields = Settings.model_fields
    assert "practice_allowed_directions" not in fields
    assert "practice_allowed_styles_by_direction" not in fields
    assert not hasattr(practice_models, "PracticeDirection")
    # The one list that stays in the code has no catalog: difficulty.
    assert "practice_allowed_difficulties" in fields


async def _deactivate_direction(session: AsyncSession, value: str) -> None:
    await session.execute(
        update(TaxonomyDirection)
        .where(TaxonomyDirection.value == value)
        .values(is_active=False)
    )


async def test_an_active_direction_and_style_pass(db_session: AsyncSession) -> None:
    await practice_service._validate_taxonomy("yoga", "hatha", db_session)
    await practice_service._validate_taxonomy("tantra", None, db_session)
    await db_session.rollback()


async def test_a_retired_direction_is_refused_though_the_code_once_listed_it(
    db_session: AsyncSession,
) -> None:
    """The union used to let a deactivated row through while the config
    list still named it -- deactivation did nothing for those ten."""
    await _deactivate_direction(db_session, "tantra")
    with pytest.raises(BadRequestError, match="not an active direction"):
        await practice_service._validate_taxonomy("tantra", None, db_session)
    await db_session.rollback()


async def test_a_direction_only_the_catalog_has_passes(
    db_session: AsyncSession,
) -> None:
    db_session.add(
        TaxonomyDirection(value="be303_consult", label="Консультация", display_order=99)
    )
    await db_session.flush()
    await practice_service._validate_taxonomy("be303_consult", None, db_session)
    await db_session.rollback()


async def test_an_unknown_direction_and_an_empty_catalog_are_400(
    db_session: AsyncSession,
) -> None:
    with pytest.raises(BadRequestError):
        await practice_service._validate_taxonomy("not_a_direction", None, db_session)
    await db_session.execute(update(TaxonomyDirection).values(is_active=False))
    with pytest.raises(BadRequestError, match="not an active direction"):
        await practice_service._validate_taxonomy("yoga", None, db_session)
    await db_session.rollback()


async def test_a_retired_style_is_refused(db_session: AsyncSession) -> None:
    await db_session.execute(
        update(TaxonomyStyle)
        .where(TaxonomyStyle.value == "hatha")
        .values(is_active=False)
    )
    with pytest.raises(BadRequestError, match="must be one of"):
        await practice_service._validate_taxonomy("yoga", "hatha", db_session)
    await db_session.rollback()


async def test_a_style_on_a_retired_stored_direction_is_400_not_500(
    db_session: AsyncSession,
) -> None:
    """PATCH of the style alone validates it against the practice's STORED
    direction (W-1); a direction the catalog has since retired is named."""
    await _deactivate_direction(db_session, "yoga")
    with pytest.raises(BadRequestError, match="no longer an active direction"):
        await practice_service._validate_style_choice("yoga", "hatha", db_session)
    # No style: nothing to check, nothing refused.
    await practice_service._validate_style_choice("yoga", None, db_session)
    await db_session.rollback()


async def test_a_failed_read_of_the_catalog_is_an_error_not_a_no(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def broken(*args, **kwargs):
        raise RuntimeError("catalog unreachable")

    monkeypatch.setattr(db_session, "execute", broken)
    with pytest.raises(RuntimeError, match="catalog unreachable"):
        await practice_service._validate_taxonomy("yoga", None, db_session)
    with pytest.raises(RuntimeError, match="catalog unreachable"):
        await practice_service._catalog_styles_for_direction("yoga", db_session)
