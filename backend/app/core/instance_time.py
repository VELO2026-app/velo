# =============================================================================
# VELO Backend -- the calendar day of the instance (BE-246)
# =============================================================================
#
# The instance's time zone is a param of the passport (settings.timezone,
# TIMEZONE; core/config.py checks it is an IANA name in velo's one form).
# This module is the ONE place that turns a moment into a day of the
# instance: the day of a session -- whose company price and psychologist's
# rate hold (finance/prices.py) and, with BE-248...BE-250, which half of a
# month and which month a session counts in -- and "today" of a price.
#
# A day of the instance, not of the viewer and not of UTC: a session at
# 00:30 in Kyiv on the 16th is the 16th for Goodo's invoice, although it is
# the 15th in UTC.
#
# NOT EVERY PERIOD OF THE APP READS IT. core/periods.py and the dashboards
# built on it (the admin's stats and revenue, the master's) keep the UTC
# calendar they had before BE-246 -- out of BE-246's fence, written down in
# its report. The instance's money is counted here.
# =============================================================================

from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from app.core.config import settings


def instance_zone() -> ZoneInfo:
    """The instance's time zone (TIMEZONE of the passport)."""
    return ZoneInfo(settings.timezone)


def instance_day(moment: datetime) -> date:
    """The calendar day `moment` falls on in the instance's time zone.

    `moment` must be aware -- every timestamp velo stores is (DateTime with
    timezone=True); a naive one would be read in the server's local zone,
    which is nobody's day, so it is refused.
    """
    if moment.tzinfo is None or moment.utcoffset() is None:
        raise ValueError("instance_day takes an aware datetime, got a naive one")
    return moment.astimezone(instance_zone()).date()


def instance_today(now: datetime | None = None) -> date:
    """Today in the instance's time zone; `now` for a test's clock."""
    return instance_day(now if now is not None else datetime.now(UTC))
