import type { Type } from '@nestjs/common';
import type { Request } from 'express';
import type { Transaction } from 'sequelize';
import type { EffectivePermissions } from './acl/acl.service.js';
import type { AdminUser, AuthUser, ReqCtx } from './auth/auth-user.js';
import type { TenantRef } from './tenancy/context.js';

/**
 * Where a project's data and rules live. The framework owns no table unless a feature says
 * `'tables'`: a project with its own schema (Ankpal) plugs its classes in, a project that lets the
 * framework own the schema (TMS) picks `'tables'`.
 */

/** The permissions a signed-in user holds (`<resource>.<action>` -> scope and limits). */
export interface AclSource {
  load(user: AuthUser, t?: Transaction): Promise<EffectivePermissions>;
}
export const ACL_SOURCE = Symbol('ACL_SOURCE');

/** Where every create, edit, delete and action is written, and where a record's history is read. */
export interface AuditSink {
  record(t: Transaction, ctx: ReqCtx, entry: AuditEntry): Promise<void>;
  /** Many entries in one write (a batch save); without it each is `record`ed. */
  recordMany?(t: Transaction, ctx: ReqCtx, entries: AuditEntry[]): Promise<void>;
  /** Newest first, at most `limit` (default 200). */
  history(ctx: ReqCtx, entityType: string, entityId: number, limit?: number): Promise<unknown[]>;
}
export interface AuditEntry {
  /** Model name. */
  entityType: string;
  entityId: number;
  /** `create`, `update`, `delete`, `restore` or `action:<name>`. */
  event: string;
  /** Snapshot (create), `{ field: [before, after] }` (update), or the action input. */
  data: Record<string, unknown> | null;
}
export const AUDIT_SINK = Symbol('AUDIT_SINK');

/** An admin's permissions on the control plane (`<resource>.<action>` -> scope and limits). */
export interface AdminAclSource {
  load(admin: AdminUser): Promise<EffectivePermissions>;
}
export const ADMIN_ACL_SOURCE = Symbol('ADMIN_ACL_SOURCE');

/** Where every admin create, edit, delete and action is written, and where a control record's history is read. */
export interface ControlAuditSink {
  record(t: Transaction, ctx: ReqCtx<AdminUser>, entry: AuditEntry): Promise<void>;
  /** Newest first, at most `limit` (default 200). */
  history(ctx: ReqCtx<AdminUser>, entityType: string, entityId: number, limit?: number): Promise<unknown[]>;
}
export const CONTROL_AUDIT_SINK = Symbol('CONTROL_AUDIT_SINK');

/**
 * Extra checks of every admin token (session revoked, admin blocked), on admin routes, before permissions. Reads
 * the control plane only. Throw `UnauthorizedException` to refuse; what it returns is merged into the admin.
 */
export interface AdminTokenValidator {
  validate(claims: Record<string, unknown>, admin: AdminUser, request: Request): Promise<Partial<AdminUser> | void>;
}
export const ADMIN_TOKEN_VALIDATOR = Symbol('ADMIN_TOKEN_VALIDATOR');

/**
 * The admin side's project parts: its admins' permissions, its audit and its session checks. `acl` and `audit` go
 * together: both given, the project's own tables; both omitted, the framework's (as `admin: 'tables'`), with only
 * the project's `tokenValidator` (an app keeping its admin accounts in its own table checks them there).
 */
export interface AdminImpl {
  acl?: Type<AdminAclSource>;
  audit?: Type<ControlAuditSink>;
  tokenValidator?: Type<AdminTokenValidator>;
  /**
   * The other control-plane panels' own parts, by panel name (`FrameworkOptions.admin.panels`): each panel's session
   * check and permission source. A panel without `acl` holds no permission; without `tokenValidator`, its tokens are
   * checked by their signature only. The audit sink is shared (it sees `admin.panel`).
   */
  panels?: Record<string, PanelImpl>;
}

/** One control-plane panel's project parts (a partner panel: its people's session check and their permissions). */
export interface PanelImpl {
  acl?: Type<AdminAclSource>;
  tokenValidator?: Type<AdminTokenValidator>;
}

/** The panels' parts, instantiated: `Map<panel name, { acl, tokenValidator }>`. */
export const PANEL_PARTS = Symbol('PANEL_PARTS');
export type PanelParts = ReadonlyMap<string, { acl?: AdminAclSource; tokenValidator?: AdminTokenValidator }>;

/** Where a tenant lives. */
export interface TenantRoute {
  companyId: number;
  /** The project's string key for the tenant (Ankpal: the schema name in the token). */
  tenantKey?: string | null;
  dbKey: string;
  schema: string;
  status: 'creating' | 'active' | 'migrating' | 'disabled';
  /** Bumped when the route changes; 0 when the project does not track it. */
  epoch: number;
}

/** A database tenants live in. */
export interface ShardInfo {
  dbKey: string;
  /** Plain connection URI (decrypted). */
  uri: string;
  status: 'standby' | 'active' | 'draining' | 'disabled';
  type: 'cloud' | 'onprem';
  poolMax?: number | null;
}

/** Routes and shards, read for every request (cached by `PlacementResolver`). */
export interface PlacementStore {
  route(ref: TenantRef): Promise<TenantRoute | null>;
  activeRoutes(): Promise<TenantRoute[]>;
  shard(dbKey: string): Promise<ShardInfo | null>;
}
export const PLACEMENT_STORE = Symbol('PLACEMENT_STORE');

/**
 * Checks a company token inside its tenant: runs in `TenantContextGuard` once the tenant context is
 * set (so it can read tenant tables), before permissions. Revocation, stored token comparison,
 * account and branch access. Throw `UnauthorizedException` to refuse. May return fields merged into
 * the user (`branchIds` loaded from the database...).
 */
export interface TokenValidator {
  validate(claims: Record<string, unknown>, user: AuthUser, request: Request): Promise<Partial<AuthUser> | void>;
}
export const TOKEN_VALIDATOR = Symbol('TOKEN_VALIDATOR');

/**
 * An integration's API key (not a token) on `@Audience('apiKey')` routes: the key's app, its company and the user it
 * acts as (whose permissions apply). Throw `UnauthorizedException` for an unknown or revoked key. It runs before the
 * tenant context, so it reads control-plane tables only.
 */
export interface ApiKeyValidator {
  validate(key: string, request: Request): Promise<AuthUser>;
}
export const API_KEY_VALIDATOR = Symbol('API_KEY_VALIDATOR');

/** `'tables'`: the framework's own tables and services. A class: the project's implementation. */
export type FeatureImpl<T> = 'tables' | Type<T>;

export interface FrameworkFeatures {
  /** Tenant permissions. Required for tenant routes that use `@RequirePermission`. */
  acl?: FeatureImpl<AclSource>;
  /** Audit of every write. Required by `TenantCrudService`. */
  audit?: FeatureImpl<AuditSink>;
  /** Routes and shards, for `tenancy.placement.strategy: 'routed'`. */
  placement?: FeatureImpl<PlacementStore>;
  /** Extra checks of every company token (and portal token: `request.audience` says which). */
  tokenValidator?: Type<TokenValidator>;
  /** Integration API keys on `@Audience('apiKey')` routes. */
  apiKeys?: Type<ApiKeyValidator>;
  /** Service contracts, outbox, inbox and `/_ops/calls` (platform and tenant as separate services). */
  services?: boolean;
  /**
   * The admin side (control plane, `FrameworkOptions.admin`). `true` / `'tables'`: the framework's admin roles,
   * permissions, catalog sync and audit tables (`AdminAclModule` serves the roles). An `AdminImpl` with `acl` and
   * `audit`: the project's own permission source and audit (Ankpal: classic's admin roles), no framework admin table.
   * An `AdminImpl` with only `tokenValidator`: the framework's tables plus the project's admin token check.
   */
  admin?: boolean | 'tables' | AdminImpl;
  /**
   * `owned`: the framework builds and migrates schemas (sync in dev, migration runner, provisioning,
   * company moves); needs `placement: 'tables'` when routed. `external` (default): another system
   * owns the schema; the framework only checks each schema has the models' tables and columns.
   */
  schema?: 'owned' | 'external';
}

/** Features after defaults. */
export type ResolvedFeatures = FrameworkFeatures & { schema: 'owned' | 'external' };

export function resolveFeatures(features: FrameworkFeatures = {}): ResolvedFeatures {
  const resolved: ResolvedFeatures = { ...features, schema: features.schema ?? 'external' };
  if (resolved.schema === 'owned' && resolved.placement && resolved.placement !== 'tables') {
    throw new Error("features.schema 'owned' builds and moves tenant places through the framework's routing tables: set features.placement to 'tables'");
  }
  return resolved;
}

export const FRAMEWORK_FEATURES = Symbol('FRAMEWORK_FEATURES');
