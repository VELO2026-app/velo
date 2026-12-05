-- =============================================================================
-- VELO -- the census of the database (BE-264): numbers only, read only
-- =============================================================================
--
-- The same lines before the old prod stops and after the database is
-- restored on the deploy machine: a row lost in the move shows as a number
-- that differs. Nothing about any person -- counts of rows and sums of money
-- columns, nothing else (tests/test_be264_db_census.py holds the form).
--
-- ONE statement, ONE text column, one line per number, `<name>|<number>`:
-- `psql -At` prints the column as it is and the verb (scripts/db_census.py)
-- prints the same column, so the two outputs agree by construction, not by
-- formatting.
--
-- TWO SCHEMAS. It runs on the old prod (main @ c40e122b, alembic
-- be108a1b2c3d) and on the head of deploy-machine; 12 migrations lie between.
-- Counted: every table the two have in common (outbox_events and
-- alembic_version left out: a live queue and the schema's own version), the
-- seven tables be90a1b2c3d4 renamed (curator_group* -> school*) under the
-- name each schema has -- to_regclass picks it, query_to_xml counts it inside
-- this same SELECT; neither name -> the query fails naming the table, never a
-- quiet zero --, and the money: the three ledgers, payments, withdrawals. A
-- table only the new schema has is not counted at all: a line printed is a
-- line that must agree.
--
-- READ ONLY: a SELECT alone; the verb runs it in a READ ONLY transaction and
-- the command for the old prod sets default_transaction_read_only.
-- =============================================================================
SELECT line FROM (
    SELECT 1 AS ord, 'rows.users|' || count(*) FROM users
    UNION ALL
    SELECT 2 AS ord, 'rows.master_profiles|' || count(*) FROM master_profiles
    UNION ALL
    SELECT 3 AS ord, 'rows.master_student|' || count(*) FROM master_student
    UNION ALL
    SELECT 4 AS ord, 'rows.master_group|' || count(*) FROM master_group
    UNION ALL
    SELECT 5 AS ord, 'rows.master_group_membership|' || count(*) FROM master_group_membership
    UNION ALL
    SELECT 6 AS ord, 'rows.group_invite|' || count(*) FROM group_invite
    UNION ALL
    SELECT 7 AS ord, 'rows.practices|' || count(*) FROM practices
    UNION ALL
    SELECT 8 AS ord, 'rows.practice_audience_group|' || count(*) FROM practice_audience_group
    UNION ALL
    SELECT 9 AS ord, 'rows.practice_directions|' || count(*) FROM practice_directions
    UNION ALL
    SELECT 10 AS ord, 'rows.practice_styles|' || count(*) FROM practice_styles
    UNION ALL
    SELECT 11 AS ord, 'rows.bookings|' || count(*) FROM bookings
    UNION ALL
    SELECT 12 AS ord, 'rows.waitlist|' || count(*) FROM waitlist
    UNION ALL
    SELECT 13 AS ord, 'rows.payments|' || count(*) FROM payments
    UNION ALL
    SELECT 14 AS ord, 'rows.purchases|' || count(*) FROM purchases
    UNION ALL
    SELECT 15 AS ord, 'rows.promos|' || count(*) FROM promos
    UNION ALL
    SELECT 16 AS ord, 'rows.withdrawals|' || count(*) FROM withdrawals
    UNION ALL
    SELECT 17 AS ord, 'rows.user_ledger|' || count(*) FROM user_ledger
    UNION ALL
    SELECT 18 AS ord, 'rows.master_ledger|' || count(*) FROM master_ledger
    UNION ALL
    SELECT 19 AS ord, 'rows.company_ledger|' || count(*) FROM company_ledger
    UNION ALL
    SELECT 20 AS ord, 'rows.diary_entries|' || count(*) FROM diary_entries
    UNION ALL
    SELECT 21 AS ord, 'rows.diary_events|' || count(*) FROM diary_events
    UNION ALL
    SELECT 22 AS ord, 'rows.checkins|' || count(*) FROM checkins
    UNION ALL
    SELECT 23 AS ord, 'rows.feedbacks|' || count(*) FROM feedbacks
    UNION ALL
    SELECT 24 AS ord, 'rows.reflections|' || count(*) FROM reflections
    UNION ALL
    SELECT 25 AS ord, 'rows.reports|' || count(*) FROM reports
    UNION ALL
    SELECT 26 AS ord, 'rows.external_activities|' || count(*) FROM external_activities
    UNION ALL
    SELECT 27 AS ord, 'rows.chat_threads|' || count(*) FROM chat_threads
    UNION ALL
    SELECT 28 AS ord, 'rows.support_threads|' || count(*) FROM support_threads
    UNION ALL
    SELECT 29 AS ord, 'rows.zoom_meetings|' || count(*) FROM zoom_meetings
    UNION ALL
    SELECT 30 AS ord, 'rows.zoom_registrants|' || count(*) FROM zoom_registrants
    UNION ALL
    SELECT 31 AS ord, 'rows.zoom_attendance_segments|' || count(*) FROM zoom_attendance_segments
    UNION ALL
    SELECT 32 AS ord, 'rows.zoom_guest_names|' || count(*) FROM zoom_guest_names
    UNION ALL
    SELECT 33 AS ord, 'rows.audit_logs|' || count(*) FROM audit_logs
    UNION ALL
    SELECT 34, 'rows.school|' || (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM ' || coalesce(
            to_regclass('public.school')::text,
            to_regclass('public.curator_group')::text,
            'census_missing_school'),
        false, true, '')))[1]::text
    UNION ALL
    SELECT 35, 'rows.school_member|' || (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM ' || coalesce(
            to_regclass('public.school_member')::text,
            to_regclass('public.curator_group_member')::text,
            'census_missing_school_member'),
        false, true, '')))[1]::text
    UNION ALL
    SELECT 36, 'rows.school_block|' || (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM ' || coalesce(
            to_regclass('public.school_block')::text,
            to_regclass('public.curator_group_block')::text,
            'census_missing_school_block'),
        false, true, '')))[1]::text
    UNION ALL
    SELECT 37, 'rows.school_invite|' || (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM ' || coalesce(
            to_regclass('public.school_invite')::text,
            to_regclass('public.curator_group_invite')::text,
            'census_missing_school_invite'),
        false, true, '')))[1]::text
    UNION ALL
    SELECT 38, 'rows.school_transfer|' || (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM ' || coalesce(
            to_regclass('public.school_transfer')::text,
            to_regclass('public.curator_group_transfer')::text,
            'census_missing_school_transfer'),
        false, true, '')))[1]::text
    UNION ALL
    SELECT 39, 'rows.school_master_offer|' || (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM ' || coalesce(
            to_regclass('public.school_master_offer')::text,
            to_regclass('public.curator_group_master_offer')::text,
            'census_missing_school_master_offer'),
        false, true, '')))[1]::text
    UNION ALL
    SELECT 40, 'rows.school_event|' || (xpath('/row/n/text()', query_to_xml(
        'SELECT count(*) AS n FROM ' || coalesce(
            to_regclass('public.school_event')::text,
            to_regclass('public.curator_group_event')::text,
            'census_missing_school_event'),
        false, true, '')))[1]::text
    UNION ALL
    SELECT 41, 'sum.user_ledger.amount_cents|' || coalesce(sum(amount_cents), 0) FROM user_ledger
    UNION ALL
    SELECT 42, 'sum.master_ledger.amount_cents|' || coalesce(sum(amount_cents), 0) FROM master_ledger
    UNION ALL
    SELECT 43, 'sum.company_ledger.amount_cents|' || coalesce(sum(amount_cents), 0) FROM company_ledger
    UNION ALL
    SELECT 44, 'sum.payments.amount_cents|' || coalesce(sum(amount_cents), 0) FROM payments
    UNION ALL
    SELECT 45, 'sum.withdrawals.amount_cents|' || coalesce(sum(amount_cents), 0) FROM withdrawals
    UNION ALL
    SELECT 46, 'sum.withdrawals.fee_cents|' || coalesce(sum(fee_cents), 0) FROM withdrawals
) AS census (ord, line)
ORDER BY ord;
