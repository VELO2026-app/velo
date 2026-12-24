"""What meet's feed tells, kept as it came (BE-401, BE-422): one row an event,
and the bookmark, both a connection's own -- two meets number their events and
meetings each by itself."""

from datetime import datetime

from sqlalchemy import DateTime, Index, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class MeetEvent(Base):
    """One event of the feed (contract §5)."""

    __tablename__ = "meet_events"

    connection: Mapped[str] = mapped_column(String(64), primary_key=True)
    event_id: Mapped[str] = mapped_column(Text, primary_key=True)
    kind: Mapped[str] = mapped_column(Text)
    meeting_id: Mapped[str | None] = mapped_column(Text, default=None)
    room_id: Mapped[str | None] = mapped_column(Text, default=None)
    participant_id: Mapped[str | None] = mapped_column(Text, default=None)
    at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    closed_by: Mapped[str | None] = mapped_column(Text, default=None)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    __table_args__ = (Index("ix_meet_events_meeting", "connection", "meeting_id"),)


class MeetFeedCursor(Base):
    """The bookmark of one connection's feed."""

    __tablename__ = "meet_feed_cursor"

    connection: Mapped[str] = mapped_column(String(64), primary_key=True)
    cursor: Mapped[str | None] = mapped_column(Text, default=None)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
