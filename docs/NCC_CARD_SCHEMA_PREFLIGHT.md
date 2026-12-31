# NCC Member Card Schema Preflight

## Purpose

This is a read-only production-database inspection checklist for the automatic NCC card issuance change. It must be completed against a verified backup or staging clone before any production rollout. Do not run destructive cleanup or remove legacy data as part of this preflight.

## 1. Confirm the current table shape

```sql
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name = 'ncc_member_cards'
ORDER BY ordinal_position;
```

Confirm that the table has the columns required by the application: `id`, `user_id`, `member_number`, `status`, `issued_at`, and `valid_until`. Record any additional legacy columns; do not drop them during this rollout.

## 2. Inventory every constraint

```sql
SELECT c.conname, c.contype, pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = current_schema()
  AND t.relname = 'ncc_member_cards'
ORDER BY c.contype, c.conname;
```

The current compatibility setup explicitly removes only the known legacy names `ncc_member_cards_member_number_check` and `ncc_member_cards_member_number_format`. If another CHECK constraint restricts `member_number`, stop and review it before applying the change. Do not automatically drop unknown constraints.

## 3. Legacy privacy-column compatibility

Older installations may contain `sex_code CHAR(1) NOT NULL` and
`sex_code_public_consent BOOLEAN NOT NULL DEFAULT FALSE CHECK (... = TRUE)`.
The application no longer asks for, writes, reads, or returns these values.
The reviewed compatibility migration preserves existing historical values,
makes both columns nullable for newly issued cards, removes the consent
default, and removes CHECK constraints that require consent to be TRUE.
It does not delete historical column data. Confirm this behavior on a staging
clone and review retention/deletion separately under the organisation's policy.

To inspect these columns before rollout:

```sql
SELECT column_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name = 'ncc_member_cards'
  AND column_name IN ('sex_code', 'sex_code_public_consent')
ORDER BY column_name;
```

## 4. Inspect indexes, triggers, and foreign keys

```sql
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = current_schema()
  AND tablename = 'ncc_member_cards'
ORDER BY indexname;

SELECT tgname, pg_get_triggerdef(oid) AS definition
FROM pg_trigger
WHERE tgrelid = 'ncc_member_cards'::regclass
  AND NOT tgisinternal
ORDER BY tgname;

SELECT conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'ncc_member_cards'::regclass
  AND contype = 'f';
```

Confirm that `user_id` is unique and references `users(id)`, and that `member_number` is globally unique. Review any existing triggers for side effects before rollout.

## 5. Check data quality without changing data

```sql
SELECT COUNT(*) AS users_without_cards
FROM users u
LEFT JOIN ncc_member_cards c ON c.user_id = u.id
WHERE c.user_id IS NULL;

SELECT member_number, COUNT(*) AS copies
FROM ncc_member_cards
GROUP BY member_number
HAVING COUNT(*) > 1;

SELECT status, COUNT(*) AS cards
FROM ncc_member_cards
GROUP BY status
ORDER BY status;

SELECT COUNT(*) AS legacy_number_count
FROM ncc_member_cards
WHERE member_number !~ '^250[0-9]{7}$';
```

Investigate duplicates, orphaned rows, unexpected statuses, and legacy numbers. Existing legacy member numbers are intentionally preserved by the compatibility trigger when only a card's status is updated.

## 6. Rollout gates

- Take and verify a restorable database backup.
- Run the PostgreSQL integration test and the complete backend test workflow on the exact candidate commit.
- Compare staging schema and data with production; document any schema differences.
- Resolve unknown member-number CHECK constraints and trigger conflicts through a separately reviewed migration.
- Confirm account creation, rollback, idempotent issuance, and legacy-card reads in staging.
- Do not enable production rollout until the migration has a reviewed rollback plan and explicit release approval.

This document is an inspection guide only. It does not authorize production changes, deletion of legacy fields, deployment, or paid infrastructure.
