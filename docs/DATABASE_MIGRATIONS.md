# EricOS database migrations

EricOS uses reviewed, additive Drizzle SQL migrations in
`server/drizzle/`.

The first migration is a safe baseline for the populated MVP
database. It represents the existing `workouts`, `projects`, and
`tool_runs` tables with `CREATE TABLE IF NOT EXISTS`, then adds the
Phase 1 analysis tables and indexes. It contains no drop, rename, or
table-copy statements.

## Commands

- `npm run db:generate --prefix server` generates a migration for
  review after a schema change.
- `npm run db:migrate --prefix server` applies reviewed migrations
  to the configured `DB_FILE_NAME`.
- `npm run db:push --prefix server` is retained for disposable local
  development only. It is not the production migration path.

Never run `db:migrate` or `db:push` against the private EricOS
database without an approved SQL review and a separately approved
backup/migration procedure.

## Phase 2 fitness foundation

`20260811225748_rainy_queen_noir/migration.sql` is the pending additive
Phase 2 normalized fitness migration. It creates exercise identity,
workout session, session exercise, and individual set tables without
altering or backfilling the legacy `workouts` table.

The migration is validated only against temporary fresh and populated
Phase 1-shaped databases during Child 1. It must not be applied to the
private EricOS database until its SQL and a backup/recovery procedure
receive separate approval. The model and compatibility strategy are
documented in [`PHASE_2_FITNESS_DATA_FOUNDATION.md`](./PHASE_2_FITNESS_DATA_FOUNDATION.md).
