import type { FreshStatisticsOptions } from './db/fresh-statistics.js';
import type { CacheRule } from './cache/cache-rules.js';
import type { Model } from 'sequelize-typescript';
import type { ModelStatic, WhereOptions } from 'sequelize';
import type { AdminUser, AuthUser, ReqCtx } from './auth/auth-user.js';
import type { PermissionEntry } from './acl/catalog-types.js';
import type { ScopeDef } from './acl/scopes.js';
import type { TenantRef } from './tenancy/context.js';
import type { PartitionConfig } from './tenancy/partition.js';
import type { LoggingOptions } from './logging/request-log.js';
import type { FieldErrors } from './errors.js';
import type { PayloadStrictness } from './payload/check-payload.js';
import type { RequestOptions } from './request/request-work.js';

export const FRAMEWORK_OPTIONS = Symbol('FRAMEWORK_OPTIONS');

export type PlacementStrategy =
  /** Every tenant at one fixed place. */
  | { strategy: 'single'; dbKey?: string; schema: string }
  /** Schema `${prefix}${companyId}` on one database. */
  | { strategy: 'schemaPerTenant'; dbKey?: string; prefix: string }
  /** Looked up in the control plane's `tenant_routing` (cached). */
  | { strategy: 'routed'; cacheMs?: number };

/** Everything the framework needs from the app. */
/** A kind of signed-in caller besides the company's users (`auth.audiences`). */
export interface AudienceDef {
  /** Whether verified claims are this audience's token. */
  matches: (claims: Record<string, unknown>) => boolean;
  /** The caller as a user of its company: `companyId`, `tenantKey`, and `partyId` for a party's portal. */
  userClaims: (claims: Record<string, unknown>) => AuthUser;
}

/**
 * The app's answer for a unique constraint it knows (`FrameworkOptions.databaseErrors.unique`): a refused write whose
 * constraint name matches `constraint` answers 422 `{ message, errors: { [field]: [message] } }` instead of the
 * generic "<field> already exists" on every key column.
 */
export interface UniqueAnswer {
  constraint: RegExp;
  /** The field the client shows it on; a function reads it from the constraint name's match. */
  field: string | ((match: RegExpExecArray) => string);
  message: string;
}

export interface FrameworkOptions {
  /** Every permission: resource, action, label, group, and the scopes the resource offers. */
  catalog: readonly PermissionEntry[];
  /**
   * How permission codes are spelled. The framework asks for `list`, `view`, `create`, `update`,
   * `delete`, `restore` and action names; `actionNames` renames them (Ankpal: `{ list: 'page', update: 'edit' }`)
   * and `code` joins resource and action (default `${resource}.${action}`).
   */
  acl?: {
    actionNames?: Record<string, string>;
    code?: (resource: string, action: string) => string;
    /**
     * Words for action names in a refusal ("You don't have permission to <label> <resource>"), on top of the framework's
     * (`view`, `create`, `update` → View, Create, Edit …). A catalog entry's own label wins.
     */
    actionLabels?: Record<string, string>;
    /**
     * `features.acl: 'tables'`: a column of `NAMES.userTable` holding the user's status (`'status'`).
     * When set, a user whose row there is gone or not `'active'` is refused (403) when permissions load.
     * Cached with the permissions: call `AclService.forgetUser` after changing it.
     */
    userStatusColumn?: string;
  };
  /** Request, SQL and step logging (see `LoggingOptions`). Default: one start and one finish line per request. */
  logging?: LoggingOptions;
  /** Scope providers beyond the built-in `all`, `branch` and `own`. */
  scopes?: ScopeDef[];
  tenancy: {
    /** Defaults to `companyId` / `company_id` / `companies`. Must be set before models are imported. */
    partition?: Partial<PartitionConfig>;
    /** The tenant of a signed-in user. Defaults to `{ companyId: user.companyId, tenantKey: user.tenantKey }`. */
    resolve?: (user: AuthUser) => TenantRef;
    /**
     * Headers a client may send, checked against the token (never used to pick the tenant): a
     * mismatch is 403. Default `{ 'x-company-id': 'companyId', 'x-tenant-id': 'tenantKey' }`;
     * `tenantKey` falls back to the company id when the tenant has no key.
     */
    headers?: Record<string, 'companyId' | 'tenantKey'>;
    placement: PlacementStrategy;
    /** Schema used when a shard has no routing row of its own. */
    sharedSchema?: string;
    /**
     * Raw SQL in a tenant context must name the company for every partitioned table it uses
     * (`tenancy/company-sql.ts`): `error` refuses a statement that does not (set it in tests and
     * scenario runs), `warn` logs it, `off` (default: no cost per query in production) skips the check.
     * Model calls are always filtered by the partition hooks.
     */
    companySql?: 'off' | 'warn' | 'error';
  };
  auth: {
    /** Maps verified access-token claims to the signed-in user. */
    userClaims: (claims: Record<string, unknown>) => AuthUser;
    /** Signs and verifies every token. Every deployment of the app shares it. */
    jwtSecret: string;
    /** Also checked when verifying (and set when signing with `SessionTokens`). */
    issuer?: string;
    audience?: string;
    /**
     * What a verified token is for. Default: its `typ` claim, else `access` when it carries the
     * partition field (a company token) and `login` otherwise.
     */
    tokenKind?: (claims: Record<string, unknown>) => 'access' | 'login' | 'admin' | null;
    /**
     * Other kinds of signed-in callers besides the company's own users: portals (a customer's or vendor's panel,
     * a salesman's or driver's app). Each names its tokens (`matches`, checked before the company kind) and maps
     * them to a user (`partyId` for a party's portal). A route serves an audience only when it says so with
     * `@Audience('<name>')`; every other route refuses its tokens. `'company'` names the company's own users.
     */
    audiences?: Record<string, AudienceDef>;
    /** `required`: the token's routing epoch must equal the route's (moves invalidate tokens). Default `off`. */
    epoch?: 'required' | 'off';
    /** Company token lifetime. Default `15m`. */
    accessTtl?: string;
    /** Lifetime of the token between password and company choice. Default `10m`. */
    loginTtl?: string;
    /** Default 30. */
    refreshTtlDays?: number;
  };
  /** Encrypts shard connection URIs stored in the framework's `tenant_shards` (`features.placement: 'tables'`). */
  secretKey?: string;
  /**
   * `alter` applies the models to the platform and every routed tenant schema at boot: local
   * development only (refused when NODE_ENV is production). Otherwise schemas change through
   * migrations (`MigrationRunner`, `npm run migrate`).
   */
  dbSync?: 'none' | 'alter';
  /**
   * Model id columns that are neither a foreign key nor declared (`@SoftRef`, `@NotARef`): `error`
   * fails building a schema (company moves rely on the declarations), `warn` logs, `off` skips.
   * Default `warn`.
   */
  refs?: { undeclared?: 'error' | 'warn' | 'off' };
  /**
   * When a tenant schema lacks a table or column the models declare: `block` refuses its requests
   * (503), `warn` logs the gaps once per schema, `off` skips the check. Default: `block` when the
   * framework owns the schema, `warn` when another system migrates it (its drift is reported, not
   * turned into an outage).
   */
  schemaParity?: 'block' | 'warn' | 'off';
  /** Folders of migration files: `control` runs once on the control plane, `tenant` in every tenant schema. */
  migrations?: { control?: string; tenant?: string };
  /** A separate database for the control plane. Unset: the primary connection, schema `platform`. */
  controlDbUri?: string;
  /** Pool sizes of non-primary shards. */
  shardPool?: { cloud?: number; onprem?: number };
  /** A non-primary shard pool idle this long is closed (default 10 minutes); reopened on next use. */
  shardIdleMs?: number;
  /**
   * Caches of database rows and the models whose writes make them stale (`cache/cache-rules.ts`): cleared after the
   * writing transaction commits, once per transaction, for the companies it touched.
   */
  cacheRules?: readonly CacheRule[];
  /**
   * Redis shared by every process of the deployment: the cluster bus (cache invalidation, realtime delivery), service
   * events and the realtime store (tickets, company versions). Unset: one process only (local bus, in-process events,
   * realtime in memory); set it whenever the deployment runs more than one process (autoscaling). `prefix` goes before
   * every key, channel and stream the framework writes there (the environment's name, e.g. `qa:`), so environments or
   * projects sharing one Redis never hear each other; default none.
   */
  redis?: { url: string; prefix?: string };
  /**
   * Every HTTP request's time slots (`@Slot`, an action's `slot`): `{ slots: { fast, medium, slow } }` in
   * milliseconds, default 30 s, 120 s and 10 min. Over its slot a request stops with 503 `timeout` (a write rolled back).
   */
  requests?: RequestOptions;
  /**
   * Idempotent saves (`Idempotency-Key` on a write): kept in this Redis (first wins, answers for `ttlMs`, default 24 h)
   * under `prefix`. Without `redis` a key is ignored (logged once).
   */
  idempotency?: { redis?: { url: string } | null; prefix?: string; ttlMs?: number };
  /**
   * Fresh table statistics after a big bulk insert (an import): after commit, in the background, `ANALYZE` of a table
   * that got at least `minRows` rows (500), at least `share` (0.2) of its last count, at most once per `throttleMs`
   * (5 min; across pods with `redis`). Off unless set. See `db/fresh-statistics.ts`.
   */
  statistics?: { afterBulkInsert?: FreshStatisticsOptions | null };
  /**
   * The admin side (control plane): who platform admins are and what they may do. Without it no
   * admin token is accepted. The admin table and sign-in are the project's; the framework keeps the
   * admin roles, permissions and audit.
   */
  admin?: {
    /** Every admin permission, like `catalog` for tenants. */
    catalog: readonly PermissionEntry[];
    /** Admin scopes beyond `all` and `own` (a partner's companies...). */
    scopes?: ScopeDef<Model, AdminUser>[];
    /**
     * The data wall of a control-plane sign-in, per model: what it may reach at all, whatever its grants (a partner
     * panel: the partner's own rows and its downline's; staff: their allotted partners). Added to every list, lookup,
     * record read, write and action of every `ControlCrudService`, like the company pin on the tenant plane, so no
     * screen can forget it. `null`: no wall for this caller and model. Not applied to uniqueness checks.
     */
    wall?: (ctx: ReqCtx<AdminUser>, model: ModelStatic<Model>) => WhereOptions | null;
    /**
     * The other panels this control plane serves, by name (Ankpal: `partner`), each with its own sign-in: which
     * verified tokens are its (`matches`, checked before `auth.tokenKind`), its user from them (`panel` is set to the
     * name), and its own data wall. Its session check and permissions are `features.admin.panels[name]`. A token no
     * panel matches is the main panel's (`userClaims`, `wall` above). Routes serve a panel only by naming it
     * (`@AdminRoutes(name)`).
     */
    panels?: Record<string, ControlPanelDef>;
    /** Maps verified admin-token claims to the admin. */
    userClaims: (claims: Record<string, unknown>) => AdminUser;
    /** Admin token lifetime. Default `8h`. */
    tokenTtl?: string;
    /**
     * `features.admin: 'tables'`: an admin edits a role to grant only what they hold themselves (scope, limits);
     * the rest is refused as a `permissions` field error. Default off.
     */
    grantWithinOwn?: boolean;
  };
  /**
   * Request payloads held to their DTO (an operation's `dto.ts`, a controller's class through `PayloadPipe`).
   * `strict` (default `error`, strict first: a field the DTO does not name is refused; `warn` drops and reports it,
   * `off` drops it — loosening is a deliberate setting; see `PayloadStrictness`).
   * `refuse` turns field errors into the app's answer (default: `payloadErrors`, 400: malformed against the contract).
   */
  payloads?: { strict?: PayloadStrictness; refuse?: (errors: FieldErrors) => Error };
  /** Database refusals the app answers in its own words (`database-errors.ts`); the first matching rule wins. */
  databaseErrors?: { unique?: UniqueAnswer[] };
  /** Service contracts between deployments (see `services/`). */
  services?: {
    /**
     * Base URL (with the global prefix) of the deployment that answers each contract this process
     * does not: `{ platform: 'http://platform:3000/api' }`. A contract answered in this process is
     * always called in process.
     */
    endpoints?: Record<string, string>;
    /** Shared secret signing calls between deployments. Required to call or be called over HTTP. */
    secret?: string;
    /** How often to publish events a crashed process left behind (ms). 0 turns the sweeper off. Default 15 s. */
    sweepMs?: number;
  };
}

/** One more control-plane panel (`FrameworkOptions.admin.panels`). */
export interface ControlPanelDef {
  matches: (claims: Record<string, unknown>) => boolean;
  userClaims: (claims: Record<string, unknown>) => AdminUser;
  wall?: (ctx: ReqCtx<AdminUser>, model: ModelStatic<Model>) => WhereOptions | null;
}
