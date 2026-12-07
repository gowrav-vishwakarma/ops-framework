import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Where a statement comes from besides its request: the operation (`<Model>.<op>`) and step file running it, or the
 * background job (`outbox-sweep`, `event:<subscription>`, an app's own) when there is no request. Named in the query
 * tag (`query-tag.ts`), so a slow query in the database's monitoring says what sent it.
 */
export interface QueryAt {
  op?: string;
  step?: string;
  job?: string;
}

const store = new AsyncLocalStorage<QueryAt>();

/** What the running code is, as far as it said (empty when nothing did). */
export const queryAt = (): QueryAt => store.getStore() ?? {};

/**
 * Runs `work` with `at` named in the tags of the statements it sends; the caller's come back after. Kept per async
 * context, so work running side by side (`Promise.all`) keeps its own names. A new operation replaces the caller's
 * operation and step (a step that saves another record: that save's own steps name themselves); a job stays.
 */
export function withQueryAt<T>(at: QueryAt, work: () => T): T {
  const outer = queryAt();
  return store.run(at.op !== undefined ? { job: outer.job, ...at } : { ...outer, ...at }, work);
}

/**
 * Runs background work (a sweep, an event's delivery, a scheduled job: no HTTP request) with `job:<name>` in the tag
 * of every statement it sends, and the operations and steps it runs after it.
 */
export function runTagged<T>(job: string, work: () => T): T {
  return store.run({ job }, work);
}

/** Runs `work` naming nothing (the request's own cancel statements: not its operation's). */
export function withoutQueryAt<T>(work: () => T): T {
  return store.run({}, work);
}
