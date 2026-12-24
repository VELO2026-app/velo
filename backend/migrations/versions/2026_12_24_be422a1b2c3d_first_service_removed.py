"""BE-422: the data of the first call service is destroyed.

THE ONE FILE that names what it destroys (owner, 24.12): the tables and
columns are looked for by their names, so one step serves a database of any
of the three places the servers stood at, and a new one, where there is
nothing to remove. After it the four have one schema.

WHAT GOES (owner, 24.12: "whole"). Every practice whose meeting is on Zoom,
in any status, with everything that refers to it. A practice is on Zoom when
its current row of meet (the highest generation) was handed to it, or when it
has a row of Zoom and none of meet. A practice of meet that keeps an old row
of Zoom from its birth stays: only that row goes, with its table.

THE ORDER, each step before the one it would stop:
  1. the notifications -- out of the outbox, sent or not; the ones comms
     already holds for later (the reminders) are cancelled by the events
     comms has for it, one per booking and per practice of the last 30 days.
     NO NETWORK HERE: a cancel is a row of the outbox, in this transaction,
     and the relay sends it after the rollout, whenever comms answers;
  2. the money. Every ledger row of a practice carries `practice=<id>` in its
     reason, in the wallet's, the master's and the company's ledger alike, and
     each movement is written with its counterparts: all of them going, the
     three ledgers still sum to zero. The purchase of a package is not a
     practice's money, though its reason names the practice it was bought on:
     it stays, and its two rows forget the practice (`package=<id>` alone is
     left of the reason); the sessions of it spent on a practice that goes are
     available again. A package refunded already takes no session back, and
     nobody is paid for it: NO ROW IS EVER ADDED to a ledger here, the
     migration makes no money (owner: destroyed, not made good). The holds of the
     requests of a "one on one" go by `request=<id>`. Then the purchases
     (RESTRICT towards practices and bookings), the promos' counters, and the
     cached balances, summed again;
  3. the requests of a "one on one" (RESTRICT), the reports, the events
     of a school that name the practice (in their data), the diary's rows
     that have no cascade (their foreign key only forgets the practice, or
     there is none);
  4. the practices; the rest goes by ON DELETE CASCADE.
The constraints themselves are not touched.

AFTER IT no row names a practice that went, with two exceptions: audit_logs,
a journal of who did what, with no foreign key, is not touched; and the
cancels of step 1 name what they cancel.

Then, for the practices that stay: the way an attendance was decided is named
without the service ('service_report'); the unsent notices of a move get the
names of the profile of this version. Their statuses and minutes stay.

Down: REFUSED. What is destroyed is not there to bring back.

Revision ID: be422a1b2c3d
Revises: be319a1b2c3d
Create Date: 2026-12-24
"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be422a1b2c3d"
down_revision: str | None = "be319a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

_TABLES = (
    "zoom_attendance_segments",
    "zoom_guest_names",
    "zoom_registrants",
    "zoom_meetings",
)

# What comms may still hold about a booking and about a practice, by the
# correlation it was sent with (core/events/reminders.py). Written out: the
# migration must not change when the lists of the code do.
_BOOKING_TYPES = (
    "booking.reminder_24h",
    "booking.reminder_1h",
    "booking.reminder_10m",
    "booking.confirmed",
    "practice.checkin_received",
)
_PRACTICE_TYPES = (
    "practice.master_reminder_1h",
    "practice.rescheduled",
    "practice.cancelled",
    "practice.cancelled_waitlist",
    "practice.cancelled_by_curator",
    "practice.cancelled_by_admin",
    "practice.price_set_by_admin",
    "practice.created_by_admin",
    "practice.edited_by_admin",
    "practice.deleted_by_admin",
    "practice.one_on_one_assigned",
    "waitlist.spot_available",
    "school.practice_published",
    "school.practice_created_for_master",
    "school.master_practice_published",
    "school.master_practice_edited",
    "school.master_practice_deleted",
)

_RENAMED_TYPES = {
    "practice.moved_to_zoom": "practice.meeting_moved",
    "practice.moved_to_zoom_admins": "practice.meeting_moved_admins",
    "practice.zoom_busy_admins": "practice.service_busy_admins",
}

_PICK_PRACTICES = """
CREATE TEMPORARY TABLE be422_gone ON COMMIT DROP AS
WITH current_row AS (
    SELECT DISTINCT ON (practice_id) practice_id, status
    FROM meet_meetings ORDER BY practice_id, generation DESC
)
SELECT p.id
FROM practices p
LEFT JOIN current_row c ON c.practice_id = p.id
WHERE c.status IN ('fell_back', 'moved', 'transferred')
   OR (c.practice_id IS NULL
       AND EXISTS (SELECT 1 FROM zoom_meetings z WHERE z.practice_id = p.id))
"""

# The practice a reason names: `...practice=<uuid>[,...]`.
_REASON_PRACTICE = "substring({}.reason from 'practice=([0-9a-f-]{{36}})')::uuid"
_REASON_REQUEST = "substring({}.reason from 'request=([0-9a-f-]{{36}})')::uuid"


def _notifications(bind: sa.Connection) -> None:
    bind.execute(
        sa.text(
            """
            DELETE FROM outbox_events o
            WHERE (
                o.payload #>> '{action_data,params,practice_id}'
                    IN (SELECT id::text FROM be422_gone)
                OR o.payload ->> 'correlation'
                    IN (SELECT 'practice:' || id FROM be422_gone)
                OR o.payload ->> 'correlation'
                    IN (SELECT 'booking:' || b.id FROM bookings b
                        JOIN be422_gone g ON g.id = b.practice_id)
                OR o.payload ->> 'correlation'
                    IN (SELECT 'one_on_one_request:' || r.id
                        FROM one_on_one_request r
                        JOIN be422_gone g ON g.id = r.practice_id)
              )
            """
        )
    )
    cancel = sa.text(
        """
        INSERT INTO outbox_events (event_type, payload)
        SELECT 'reminder_cancel', jsonb_build_object(
            'v', 1,
            'types', CAST(:types AS jsonb),
            'correlation', x.correlation,
            '_request_id', gen_random_uuid()::text)
        FROM (
            SELECT CASE WHEN :per_booking THEN 'booking:' || b.id
                        ELSE 'practice:' || p.id END AS correlation
            FROM be422_gone g
            JOIN practices p ON p.id = g.id
            LEFT JOIN bookings b ON :per_booking AND b.practice_id = p.id
            WHERE p.scheduled_at > now() - interval '30 days'
              AND (b.id IS NOT NULL OR NOT :per_booking)
            ORDER BY 1
        ) x
        """
    ).bindparams(sa.bindparam("per_booking", type_=sa.Boolean()))
    for per_booking, types in ((True, _BOOKING_TYPES), (False, _PRACTICE_TYPES)):
        listed = "[" + ", ".join(f'"{t}"' for t in types) + "]"
        bind.execute(cancel, {"per_booking": per_booking, "types": listed})


def _money(bind: sa.Connection) -> None:
    def run(sql: str) -> None:
        bind.execute(sa.text(sql))

    run(
        """
        CREATE TEMPORARY TABLE be422_owners ON COMMIT DROP AS
        SELECT user_id FROM purchases WHERE practice_id IN (SELECT id FROM be422_gone)
        UNION SELECT user_id FROM one_on_one_request
            WHERE practice_id IN (SELECT id FROM be422_gone)
        UNION SELECT user_id FROM master_ledger
            WHERE practice_id IN (SELECT id FROM be422_gone)
        """
    )
    # Sessions of a package spent on these practices and not given back. A
    # refunded package takes none, and nothing is paid in their place.
    run(
        """
        UPDATE session_packages s
        SET sessions_available = s.sessions_available + spent.n
        FROM (
            SELECT package_id, count(*) AS n FROM purchases
            WHERE package_id IS NOT NULL AND status <> 'refunded'
              AND practice_id IN (SELECT id FROM be422_gone)
            GROUP BY package_id
        ) spent
        WHERE s.id = spent.package_id AND s.status = 'active'
        """
    )
    for table in ("user_ledger", "master_ledger", "company_ledger"):
        run(
            f"""
            DELETE FROM {table} l
            WHERE (l.reason LIKE '%practice=%'
                   AND l.reason NOT LIKE 'package:%'
                   AND {_REASON_PRACTICE.format("l")}
                       IN (SELECT id FROM be422_gone))
               OR (l.reason LIKE 'request\\_%'
                   AND {_REASON_REQUEST.format("l")}
                       IN (SELECT r.id FROM one_on_one_request r
                           JOIN be422_gone g ON g.id = r.practice_id))
            """
        )
    # The purchase of a package stays, the practice it was bought on is not
    # there to be named.
    for table in ("user_ledger", "company_ledger"):
        run(
            f"""
            UPDATE {table} l
            SET reason = regexp_replace(l.reason, ',?practice=[0-9a-f-]{{36}}', '')
            WHERE l.reason LIKE 'package:%'
              AND {_REASON_PRACTICE.format("l")} IN (SELECT id FROM be422_gone)
            """
        )
    run(
        """
        UPDATE promos SET used_count = greatest(0, promos.used_count - used.n)
        FROM (
            SELECT promo_id, count(*) AS n FROM purchases
            WHERE promo_id IS NOT NULL
              AND practice_id IN (SELECT id FROM be422_gone)
            GROUP BY promo_id
        ) used
        WHERE promos.id = used.promo_id
        """
    )
    run("DELETE FROM purchases WHERE practice_id IN (SELECT id FROM be422_gone)")
    run(
        """
        UPDATE users u SET balance_cents = coalesce((
            SELECT sum(l.amount_cents) FROM user_ledger l
            WHERE l.user_id = u.id AND l.status = 'done'), 0)
        WHERE u.id IN (SELECT user_id FROM be422_owners)
        """
    )
    run(
        """
        UPDATE master_profiles m SET
            frozen_cents = coalesce((
                SELECT sum(l.amount_cents) FROM master_ledger l
                WHERE l.user_id = m.user_id AND l.status = 'done'
                  AND l.is_frozen), 0),
            available_cents = coalesce((
                SELECT sum(l.amount_cents) FROM master_ledger l
                WHERE l.user_id = m.user_id AND l.status = 'done'
                  AND NOT l.is_frozen), 0)
        WHERE m.user_id IN (SELECT user_id FROM be422_owners)
        """
    )


def _rest(bind: sa.Connection) -> None:
    for sql in (
        "DELETE FROM one_on_one_request "
        "WHERE practice_id IN (SELECT id FROM be422_gone)",
        "DELETE FROM school_event "
        "WHERE data ->> 'practice_id' IN (SELECT id::text FROM be422_gone)",
        "DELETE FROM reports WHERE target_type = 'practice' "
        "AND target_id IN (SELECT id FROM be422_gone)",
        # Every diary event of a practice names it in its snapshot, but the
        # check-in's and the feedback's are found by their own row too.
        """
        DELETE FROM diary_events e
        WHERE e.snapshot ->> 'practice_id' IN (SELECT id::text FROM be422_gone)
           OR (e.source_type = 'practice'
               AND e.source_id IN (SELECT id FROM be422_gone))
           OR (e.source_type = 'booking' AND e.source_id IN (
               SELECT id FROM bookings
               WHERE practice_id IN (SELECT id FROM be422_gone)))
           OR (e.source_type = 'checkin' AND e.source_id IN (
               SELECT id FROM checkins
               WHERE practice_id IN (SELECT id FROM be422_gone)))
           OR (e.source_type = 'feedback' AND e.source_id IN (
               SELECT id FROM feedbacks
               WHERE practice_id IN (SELECT id FROM be422_gone)))
           OR (e.source_type = 'diary_entry' AND e.source_id IN (
               SELECT id FROM diary_entries
               WHERE practice_id IN (SELECT id FROM be422_gone)))
        """,
        "DELETE FROM diary_entries WHERE practice_id IN (SELECT id FROM be422_gone)",
        "DELETE FROM practices WHERE id IN (SELECT id FROM be422_gone)",
    ):
        bind.execute(sa.text(sql))


def _columns(bind: sa.Connection, table: str) -> set[str]:
    return {column["name"] for column in sa.inspect(bind).get_columns(table)}


def upgrade() -> None:
    bind = op.get_bind()
    if sa.inspect(bind).has_table("zoom_meetings"):
        bind.execute(sa.text(_PICK_PRACTICES))
        count = bind.execute(sa.text("SELECT count(*) FROM be422_gone")).scalar_one()
        logger.info("be422: %s practice(s) of the first service removed", count)
        _notifications(bind)
        _money(bind)
        _rest(bind)

    if "zoom_minutes_present" in _columns(bind, "bookings"):
        op.execute(
            "UPDATE bookings SET minutes_present = zoom_minutes_present "
            "WHERE zoom_minutes_present IS NOT NULL"
        )
    op.execute("ALTER TABLE bookings DROP COLUMN IF EXISTS zoom_minutes_present")
    op.execute(
        "UPDATE bookings SET attendance_decided_via = 'service_report' "
        "WHERE attendance_decided_via IN ('zoom_report', 'meet_feed')"
    )
    for old, new in _RENAMED_TYPES.items():
        bind.execute(
            sa.text(
                "UPDATE outbox_events SET payload = "
                "jsonb_set(payload, '{type}', to_jsonb(CAST(:new AS text))) "
                "WHERE published_at IS NULL AND payload ->> 'type' = :old"
            ),
            {"old": old, "new": new},
        )

    for table in _TABLES:
        op.execute(f"DROP TABLE IF EXISTS {table}")
    op.execute("DROP TABLE IF EXISTS meeting_transfers")
    op.execute("ALTER TABLE meet_meetings DROP COLUMN IF EXISTS zoom_handover_until")
    op.execute(
        "ALTER TABLE instance_settings DROP COLUMN IF EXISTS meeting_platform_start"
    )


def downgrade() -> None:
    raise NotImplementedError(
        "be422a1b2c3d destroys data; go back by the copy of the database"
    )
