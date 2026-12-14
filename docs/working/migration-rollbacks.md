# Migration rollbacks

Issue #98. CLAUDE.md rule 3 says migrations must be additive and reversible unless a migration plan is explicit. This file sets how that is written down and checked.

## Convention

Every new migration carries its own undo steps as a comment block in the same file:

```sql
-- Rollback:
-- ALTER TABLE things DROP COLUMN new_column;
```

or, when it cannot be undone cleanly:

```sql
-- Rollback: not reversible. <why, and the plan: for example restore from the pre-deploy backup, or the forward fix to apply>
```

Why a comment and not a paired `.down.sql` file: `scripts/db-migrate.sh` applies every `*.sql` file in `db/migrations`, so a down file would run as a forward migration. Keeping the steps in the file also keeps them next to the change they undo.

Write the steps so they run in order against a database where the migration was applied. Where a migration rewrites data (a status backfill, a type change), say what the undo loses or what has to be mapped back first.

## Check

`scripts/check-migration-rollback.mjs` runs in the CI lint job. It fails any migration with a prefix above **216** that has no `-- Rollback:` line with text after it (the older `-- Reversal` wording also counts). Tests: `scripts/check-migration-rollback.test.mjs`.

Migrations 001 to 216 were written before the rule and are grandfathered. Do not edit applied migrations to add notes; write the plan here instead.

## Plans for grandfathered migrations named in issue #98

### 082_mileage_odometer.sql

The file already has a reversal block at the end. Before running it, rows that rely on the new rules must be fixed, or the restored constraints fail:

```sql
-- Rows with no miles (odometer-only sessions) break the restored NOT NULL.
UPDATE mileage_logs SET miles = end_odometer - start_odometer
  WHERE miles IS NULL AND start_odometer IS NOT NULL AND end_odometer IS NOT NULL;
-- Then the file's reversal block, plus dropping the two constraints it added:
ALTER TABLE mileage_logs DROP CONSTRAINT IF EXISTS mileage_logs_value_check;
ALTER TABLE mileage_logs DROP CONSTRAINT IF EXISTS mileage_logs_odometer_pair;
```

Dropping the odometer, vehicle, trip type and link columns loses that data.

### 137_project_work_order_visit_schema.sql

The file's reversal notes cover the trigger, the new column and the type check, and say to "restore prior status checks manually". The prior checks, taken from the migrations that created them:

```sql
-- work_orders: from 125_work_orders.sql. 137 renamed in_progress to dispatched,
-- and added ready, waiting, approved and closed. Map them back first.
UPDATE work_orders SET status = 'in_progress' WHERE status IN ('dispatched', 'waiting');
UPDATE work_orders SET status = 'scheduled'   WHERE status = 'ready';
UPDATE work_orders SET status = 'completed'   WHERE status IN ('approved', 'closed');
ALTER TABLE work_orders DROP CONSTRAINT IF EXISTS work_orders_status_check;
ALTER TABLE work_orders ADD CONSTRAINT work_orders_status_check
  CHECK (status IN ('draft','scheduled','in_progress','completed','cancelled'));
-- work_orders_job_required_non_draft also existed before 137 (125); keep it.

-- visits status: from 001_core_schema.sql.
UPDATE visits SET status = 'scheduled'   WHERE status IN ('dispatched', 'traveling');
UPDATE visits SET status = 'in_progress' WHERE status = 'waiting';
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_status_check;
ALTER TABLE visits ADD CONSTRAINT visits_status_check
  CHECK (status IN ('scheduled','arrived','in_progress','completed','cancelled'));

-- visit_type: from 076_site_visit_type.sql. 137 added sales_walkthrough.
UPDATE visits SET visit_type = 'site_visit' WHERE visit_type = 'sales_walkthrough';
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_visit_type_check;
ALTER TABLE visits ADD CONSTRAINT visits_visit_type_check
  CHECK (visit_type IN ('standard','site_visit','realtor_baseline','membership_health_check','punch_list'));
```

The status mapping loses the finer statuses 137 introduced, and the backfill that linked orphan work orders to jobs (or set them back to draft) is not undone.

`validate_visit_transition()` was replaced by 137 and again by `140_site_visit_assessment_complete_transition.sql`. Roll back 140 first, then restore the version from `044_visit_cancel_from_in_progress.sql`. Later migrations and app code use the 137 statuses, so in practice this rollback only makes sense right after 137 was applied; on today's schema, fix forward instead.
