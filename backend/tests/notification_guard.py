# =============================================================================
# VELO -- the notification guard (BE-174, BE-269)
# =============================================================================
# Every notification_request the backend writes into the outbox during the
# suite is checked at the moment it is INSERTED:
#
#   - its type is declared in comms-profile/types.yaml (comms refuses an
#     undeclared type at intake);
#   - BE-269: for a type a person reads, its action_data carries EXACTLY
#     the variables contracts/comms-texts.yaml lists for the type -- none
#     missing, none None, none beyond the list -- and a type the contract
#     marks `emitted: false` is not sent at all;
#   - BE-269 part 2: NO WORDS in a job of a type whose words are its
#     templates (`words: core`): no title, no body -- the brands' templates
#     write them, in the reader's language. A `words: request` type (the
#     announcement) carries both: a person wrote them.
#
# WHY THE CONTRACT AND NOT THE SHEETS. The templates left this repository
# for the brands' texts packages (comms v4.4, form D; BE-268): the sheets a
# job meets are not here to read. The contract is the meeting point: the
# suite holds the jobs to it (here), and every brand's comms/
# (backend/scripts/check_comms_texts.py and comms validate, CI) reads only
# what it allows.
# A variable a template reads and the job lacks is not printed by comms --
# the whole field falls back to the stored text, and with v4.4's
# template-only requests there is no stored text; a None prints "None".
# Both reach a person; neither fails anything on velo's side.
#
# HOW. An ORM `before_insert` listener on OutboxEvent: every outbox row in
# app/ is born in core/events/service.py emit_event as OutboxEvent(...) +
# session.add, so the listener sees each one, whatever the call site and
# whatever a test does afterwards. It does not RAISE -- an emit inside a
# try/except would swallow it -- it records; conftest.py turns the record
# into a failure when the test is torn down, so a test that cleans the
# outbox before it ends, or never looks at the outbox, still fails.
#
# BLIND SPOTS, said out loud: a test that replaces emit_notification /
# emit_event with a stand-in writes no row, and a type no test emits is
# never seen. The second list is printed at the end of every run
# (conftest.py, pytest_terminal_summary); a mocked site shows up there.
#
# OPT-OUT: @pytest.mark.notification_by_hand, ONLY for a test of the
# emitting MECHANISM that hands emit_notification a payload of its own
# making (a synthetic action_data for a real type). A product site never
# qualifies -- that is what the guard is for.
# =============================================================================
from __future__ import annotations

from dataclasses import dataclass, field
from functools import cache
from typing import Any

from sqlalchemy import event

from app.core.events.models import OutboxEvent
from app.core.events.service import EVENT_NOTIFICATION_REQUEST
from scripts.check_comms_texts import load_contract, load_profile

# The job's routing, not variables of a template (notify.py, action_data).
_ROUTING = frozenset({"action", "params"})

# KNOWN CEILING -- the account letters still carry words written in code.
#   1. Mechanics: account.exists, account.password_changed,
#      account.telegram_linked and account.email_changed (the letter to the
#      previous address, BE-270) are sent from app/modules/auth/ with an
#      English title and body; comms renders the brands' templates over
#      them (the template wins), so the person reads the template -- but the
#      words still sit in the core, and the guard lets these four carry
#      them while every other `words: core` type may not.
#   2. Status: acknowledged by design.
#   3. Task: none yet -- BE-276 and BE-270 landed with these words kept;
#      taking them out is Alfa's line's (app/modules/auth/ is hers), by the
#      dispatcher's ruling on BE-269 part 2, and no card names it yet.
#   4. Unfreeze when: an emit site of one of these types stops passing
#      title/body -- test_be269_no_words_in_core.py
#      (test_the_tolerated_letters_still_carry_words) then fails and names
#      the type, so the set cannot outlive the words it tolerates.
#   5. Agreed fix: drop title=/body= at the five emit sites of auth/ and
#      empty this set, in the same delivery.
#   6. Rejected: touching auth/ in BE-269 part 2 -- two lines in one file
#      at once (the dispatcher's ruling); marking the three `words: request`
#      in the contract -- they are core words, and the contract would lie
#      to the brands' authors.
WORDS_TOLERATED = frozenset({
    "account.exists", "account.password_changed", "account.telegram_linked",
    "account.email_changed",
})


@cache
def declared_types() -> frozenset[str]:
    """Every type comms-profile/types.yaml declares."""
    return frozenset(load_profile())


@cache
def contract() -> dict[str, dict[str, Any]]:
    """contracts/comms-texts.yaml: the types a person reads."""
    return load_contract()


def check(payload: dict[str, Any]) -> list[str]:
    """The guard's verdict on one notification_request payload -- [] is
    clean. Each entry names the type and the variable."""
    type_key = payload.get("type")
    if type_key not in declared_types():
        return [f"{type_key!r}: not declared in comms-profile/types.yaml"]
    record = contract().get(type_key)
    if record is None:
        return []  # not a type a person reads (llm): no template to fill
    if record.get("emitted") is False:
        return [f"{type_key}: sent, but the contract says no code sends it"]
    words = [key for key in ("title", "body") if key in payload]
    if record["words"] == "request":
        if len(words) != 2:
            return [f"{type_key}: a person's words, title and body, are not sent"]
    elif words and type_key not in WORDS_TOLERATED:
        return [f"{type_key}: sends {' and '.join(words)} -- its templates write them"]
    sent = {
        key: value
        for key, value in (payload.get("action_data") or {}).items()
        if key not in _ROUTING
    }
    owed = set(record["variables"])
    problems = [f"{type_key}: {{{name}}} is not sent" for name in owed - set(sent)]
    problems += [
        f"{type_key}: {{{name}}} is None" for name in owed & set(sent)
        if sent[name] is None
    ]
    problems += [
        f"{type_key}: {{{name}}} is sent, not in contracts/comms-texts.yaml"
        for name in set(sent) - owed
    ]
    return sorted(problems)


@dataclass
class Guard:
    """What the listener saw: violations since the current test began, and
    every type emitted in the whole run."""

    violations: list[str] = field(default_factory=list)
    emitted: set[str] = field(default_factory=set)
    by_hand: bool = False

    def on_insert(self, _mapper, _connection, target: OutboxEvent) -> None:
        if target.event_type != EVENT_NOTIFICATION_REQUEST:
            return
        payload = target.payload or {}
        self.emitted.add(str(payload.get("type")))
        if self.by_hand:
            return
        self.violations.extend(check(payload))

    def install(self) -> None:
        event.listen(OutboxEvent, "before_insert", self.on_insert)

    def installed(self) -> bool:
        return event.contains(OutboxEvent, "before_insert", self.on_insert)

    def never_emitted(self) -> list[str]:
        """Types of the contract the run never wrote -- the guard's blind
        spots. A type the contract marks `emitted: false` is sent by no
        code, so it is not one; the llm types are not in the contract."""
        return sorted(
            type_key
            for type_key, record in contract().items()
            if record.get("emitted") is not False and type_key not in self.emitted
        )


GUARD = Guard()
