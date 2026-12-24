"""How long each person was in meetings of meet, by its feed (BE-401).

Each event by its `at`, per meeting:
  - entered: one more connection of the person; left: one fewer (never below
    none -- a `left` without an `entered` is skipped);
  - present while at least one is open: two devices of one person at once do
    not count twice;
  - still open at the end: until the meeting's closed_at; a meeting with none
    -- meet lost it -- does not count the open tail: nothing says when it
    ended.
"""

from collections import defaultdict
from collections.abc import Mapping
from datetime import datetime

from app.modules.stream.connectors.meet.models import MeetEvent

Interval = tuple[datetime, datetime]


def presence_intervals(
    events: list[MeetEvent], closed_at: datetime | None
) -> tuple[list[Interval], bool]:
    """One person's intervals in ONE meeting, and whether an open tail was
    dropped."""
    ordered = sorted(
        (e for e in events if e.at is not None and e.kind in ("entered", "left")),
        key=lambda e: (e.at, 0 if e.kind == "left" else 1),
    )
    intervals: list[Interval] = []
    open_count = 0
    since: datetime | None = None
    for event in ordered:
        if event.kind == "entered":
            if open_count == 0:
                since = event.at
            open_count += 1
        elif open_count > 0:
            open_count -= 1
            if open_count == 0 and since is not None:
                intervals.append((since, event.at))
                since = None
    if since is None:
        return intervals, False
    if closed_at is None:
        return intervals, True
    if closed_at > since:
        intervals.append((since, closed_at))
    return intervals, False


def union_seconds(intervals: list[Interval]) -> int:
    """The length of the union of the intervals, whole seconds."""
    total = 0.0
    end: datetime | None = None
    for a, b in sorted(intervals):
        if end is None or a > end:
            total += (b - a).total_seconds()
            end = b
        elif b > end:
            total += (b - end).total_seconds()
            end = b
    return int(total)


def presence_seconds(
    events: list[MeetEvent], closed: Mapping[str, datetime | None], host: str
) -> tuple[dict[str, int], int]:
    """Seconds per participant_id over the meetings `closed` names, the host
    left out; and the number of open tails dropped."""
    grouped: dict[tuple[str, str], list[MeetEvent]] = defaultdict(list)
    for event in events:
        if event.participant_id is not None and event.participant_id != host:
            grouped[(event.participant_id, event.meeting_id)].append(event)
    per_person: dict[str, list[Interval]] = defaultdict(list)
    dropped = 0
    for (person, meeting_id), own in grouped.items():
        intervals, lost = presence_intervals(own, closed[meeting_id])
        per_person[person].extend(intervals)
        dropped += lost
    return {person: union_seconds(iv) for person, iv in per_person.items()}, dropped
