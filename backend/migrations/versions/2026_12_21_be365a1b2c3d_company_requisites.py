"""BE-365: the requisites of a company -- its contact's address, its contract.

Owner's ruling 79 (21.12): the admin screens' backend is the backend line's
again, and the card of a company (FE-357) keeps what it already shows -- the
address of the company's contact person, the number and the day of its
contract (app/modules/schools/models.py School).

  - `school.contact_email` -- String(254), the account's address column
    (users.email) and its rule's bound (auth/email_login.py check_address);
  - `school.contract_number` -- String(100);
  - `school.contract_date` -- Date.

All three nullable, NULL -- not written down; no rows to fill: every school
starts with none. No CHECK: the rules are the one writer's
(admin/schools/service.py set_school_requisites).

Revision ID: be365a1b2c3d
Revises: be314a1b2c3d
Create Date: 2026-12-21
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be365a1b2c3d"
down_revision: str | None = "be314a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "school", sa.Column("contact_email", sa.String(254), nullable=True),
    )
    op.add_column(
        "school", sa.Column("contract_number", sa.String(100), nullable=True),
    )
    op.add_column(
        "school", sa.Column("contract_date", sa.Date(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("school", "contract_date")
    op.drop_column("school", "contract_number")
    op.drop_column("school", "contact_email")
