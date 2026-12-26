"""The order in which VELO takes row locks (BE-116).

The one place it is written. No code here: a module that takes locks points at
a section below and keeps, beside the lock, only why that path takes it so.

A transaction walks down section 1 and never comes back up. It may skip
positions. A row it holds already it may take again, no harder than it holds
it: that waits for nobody. The rows are taken before the first write that
needs them, at the strength they end up needing. The isolation level is READ
COMMITTED, so what was read before a lock is read again under it (with
populate_existing where the session held the object).


1. THE LINE

     1  the admin roster (an advisory lock)
     2  master_student_invite    the master's link row
     3  master_student           the pair (master, student), then his places
                                 in the master's groups
     4  school_member
     5  users, then master_profiles FOR SHARE: section 3
     6  school_transfer
     7  school_invite
     8  school_block
     9  practices                all in one statement, ORDER BY id
    10  the rows under a practice: section 2
    11  users                    the people of the money, by id
    12  session_packages         by id
    13  the ledgers' owners      their users rows FOR KEY SHARE, then their
                                 master_profiles FOR UPDATE, each by user_id
    14  promos
    15  school_master_offer
    16  school                   once
        new rows: a journal event, a member, a block, an offer

   A position is a rule because an INSERT locks too: its foreign keys take
   KEY SHARE on every row they reference. A row taken by such an INSERT and
   wanted harder later is an upgrade, and two transactions that both hold the
   KEY SHARE wait for each other.

   A join by the master's link (master_student_join) is a row under the link
   row: its writers hold position 2, so it is written wherever they need it.

   One person has a member row in a school or a block row, never both, so
   the two are never taken in opposite orders for him.

   By id means one order for everybody: two writers of several rows of one
   kind meet at the lowest row they share, and the second waits holding none
   of the others.


2. PRACTICES, AND THE ROWS UNDER ONE

   A writer of more than one practice takes ALL of them in ONE statement,
   ORDER BY id, FOR UPDATE, and no practice before or after it. What it must
   decide on is read without a lock first and decided again on the locked
   rows. A row the read did not find is left alone or refused, never taken by
   a second statement. (The worker's claim of the practices that are due is
   FOR UPDATE SKIP LOCKED and let go at once: it waits for nobody.)

   Under a practice stand: bookings, waitlist, one_on_one_link and
   one_on_one_request, purchases, session_outcomes, practice_meetings and
   meeting_participants. Whoever writes one of them holds its practice, so
   among themselves they have no order, and taking one late -- a purchase
   after the owners, a queue entry after the school -- waits for nobody.

   Taken without the practice:
     - one booking's join and leave marks: that booking alone;
     - an admin's correction of an outcome: the outcome, its purchase, then
       positions 11-13. The booking is over by then, and nobody else writes
       those rows;
     - the worker of the meetings: a meeting's row, then the advisory lock of
       the places; the one reader of a service's feed: the rows of the
       meetings it tells of.


3. THE MASTER'S PROFILE STANDS IN TWO PLACES

   After the practice (13) for whoever moves money. Before it (5) for whoever
   acts FOR a master and must find him verified: creating a practice for him,
   publishing his draft, offering him mastership. In both places his users
   row comes first.

   The two do not close a cycle. For one, a writer at 13 would have to hold a
   practice that a writer at 5 wants. At 13 the practice is one people book or
   have booked; at 5 it is a draft, a new one, or none. The one overlap is a
   block in a school, which also holds the blocked master's own practices,
   drafts included: a publication for him takes his member row (4) first and
   meets the block there.

   A person made a master is at 5 as well: his users row, his profile FOR
   UPDATE, then his offers (15). A refusal of his application takes the
   profile and the offers.


4. THE USERS ROW

   Before master_profiles, always: for one person, and between two (a buyer
   before the owners of his money). An INSERT that references a person after
   his profile is a users row after a profile too.

   After the practice. Whoever inserts a row that references a practice after
   taking a person takes the practice first, if only FOR KEY SHARE (the
   purchase of a package).

   FOR NO KEY UPDATE, the strength of a balance or of credentials. It excludes
   every other writer of the row and lets through the KEY SHARE of a child's
   INSERT. A writer of a key column (telegram_id, email) takes the row FOR
   UPDATE at once, holding nothing yet. Who must take the row before he reads
   it, and why: users/service.py.

   Joining a closed school takes the joiner's row FOR SHARE and then INSERTs
   the member row. That is 11 before 4 on paper only: a new key waits for
   nobody.


5. THE SCHOOL

   Last of the rows somebody else may be waiting for, once, and before any
   row that references it is inserted, at the strength the function needs. Who
   has it goes on only to rows he holds, rows under a practice he holds, and
   new rows. Deleting a school deletes its children first, by hand, and clears
   its practices: a cascade would take them after the school.

   ITS OFFERS GO BEFORE ITS PRACTICES THERE, 15 before 9. It closes no cycle:
   the one writer that comes to an offer (15) holding practices (9) is a block
   in the school, and it waits at the member row (4), which the deletion takes
   first of all. Everybody else who takes an offer holds no practice.


6. CHAINS OF THEIR OWN

   Each shares no row with the rest of this record but the one it ends in.

     instance_settings -> school                       admin/settings, admin/schools
     mcp_tokens (by id) -> users                       mcp/service.py
     practice_directions (all, by id) -> master_profiles (by user_id)
       -> practice_directions, practice_styles         admin/taxonomy/renames.py
     users -> master_profiles -> master_documents      masters/documents_service.py
     withdrawals -> users, master_profiles (13)        admin/withdrawals/service.py
     velpay_facts -> topup_invoices -> users,
       or -> velpay_held_facts                         velpay/facts.py
     support_tickets -> llm_daily_quotas
       -> support_translation_jobs                     support/translation.py
     llm_daily_quotas -> master_bio_translations,
       one master after another, by id                 masters/bio_translation.py
     comms_resyncs -> outbox_events                    core/events/resync.py
     legal_consents, by (document, version)            legal/service.py
     a company's finance (an advisory lock) -> its
       prices, terms and marks                         finance/locks.py
"""
