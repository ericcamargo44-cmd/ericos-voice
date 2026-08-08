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
