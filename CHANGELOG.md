# Changelog: ops framework

Append only: oldest first, each change an app can see or use added at the end under its date, in the same commit as the change. An app that updates reads from the date it last updated. **Do:** marks what an app has to do or check. The how-to is in [`docs/ops.md`](docs/ops.md) (section in brackets), reports in [`docs/reports.md`](docs/reports.md). Small fixes, and anything before the first date, are in `git log -- src`.

## 2026-11-25 to 2026-11-28

- **Reports:** the report language (RDL2), compiler, runner and studio routes [`docs/reports.md`]. The company always fails closed.
- `editable(row, ctx)` on a CRUD service; `ctxFor(ctx, operation)`; `decryptSecret`; `admin.grantWithinOwn`; labels on `TenantRunner.forEach`.
- **Do:** `acl.userStatusColumn` refuses a user whose row is gone (403); before, a missing row passed.

## 2026-12-03 to 2026-12-05

- Realtime socket server: one path per concern, tickets, rooms, company versions [Realtime].
- `redis.prefix` before every key, channel and stream. **Do:** set one per environment when environments share a Redis.
- `createMany`: many new records as one operation [Many new records at once].
- Control plane: panels (`admin.panels`), a wall per sign-in, only routes naming a panel open in it [Admin side].
- Actions: a `select` input with `options`; `bulkStatusAction`.
- `changed(field)` compares JSON columns as JSON.

## 2026-12-07 to 2026-12-09

- `actionStates(ctx, ids)`: the allowed actions of records another read loaded.
- Lists count faster, and `?count=0` reads a page without the count.
- Query tags: route, operation and step on every statement [A request's life].
- RDS Proxy connections pinned by very long SQL are retired [Tenancy].

## 2026-12-15

- Reports: `ReportUser.today`, the business's own day for `today`, `fyToDate` and `monthStart`. **Do:** set it, or the server's UTC day counts (in India yesterday until 05:30).

## 2026-12-25

- Report column filters: "not" filters (`$ne`, `$notILike`, `$notBetween`, `$notIn`) apply and keep rows with no value; several operators on one column all apply; an empty pick list (`$in: []`) finds nothing. `splitColumnWhere` for documents found by their lines. **Do:** a caller that sent `$in: []` meaning "no filter" leaves the filter out instead.

## 2026-12-31

- Reports: `rowScope.documents`, a model scoped by the document each row names by type and id (a commission of an invoice, a receipt or a note) [`docs/reports.md`, Row scope].
