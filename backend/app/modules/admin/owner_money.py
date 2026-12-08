# =============================================================================
# VELO Backend -- the money inside operator answers is the owner's (BE-301)
# =============================================================================
#
# Owner ruling 07.12: the owner sees the money, an admin does not. A route
# that is money as a whole is the owner's (get_current_owner: withdrawals,
# promos, revenue). A route an admin needs that carries some money among
# its other fields answers those fields null to anyone but the owner --
# THEY ARE LISTED HERE, the one list: the answer is cleaned by
# without_owner_money just before it leaves, and
# tests/test_be301_owner_role.py holds every operator route against it (a
# money field outside this list, on a route an admin reaches, is red).
#
# A list item, a detail and an advisory are cleaned the same way: the
# walk goes through fields, lists and nested models, and clears a listed
# field wherever its model appears. A computed value that reads the money
# (RevokeMasterAdvisory.has_warnings) is computed before -- the flag
# stays, the sums go (owner ruling 08.12).
# =============================================================================

from pydantic import BaseModel

from app.modules.users.models import User, UserRole

# Model class name -> the fields answered null to anyone but the owner.
# Names, as OpenAPI names the components the test reads; a subclass is
# listed by itself (AdminMasterDetail carries AdminMasterListItem's field
# and is named). Every field listed is nullable in its schema.
OWNER_MONEY_FIELDS: dict[str, frozenset[str]] = {
    "AdminMasterListItem": frozenset({"available_cents"}),
    "AdminMasterDetail": frozenset({"available_cents"}),
    "RevokeMasterAdvisory": frozenset(
        {"available_cents", "frozen_cents", "pending_withdrawals"}
    ),
    "AdminUserListItem": frozenset({"balance_cents"}),
}


def _clear(value: object) -> None:
    if isinstance(value, BaseModel):
        for name in OWNER_MONEY_FIELDS.get(type(value).__name__, ()):
            setattr(value, name, None)
        for name in type(value).model_fields:
            _clear(getattr(value, name))
    elif isinstance(value, list | tuple):
        for item in value:
            _clear(item)


def without_owner_money[T: BaseModel](viewer: User, answer: T) -> T:
    """The answer as `viewer` may see it: the listed money fields cleared
    unless the viewer is the owner (in owner mode -- the role is the mode).
    Cleans in place and returns the same object."""
    if viewer.role != UserRole.OWNER:
        _clear(answer)
    return answer
