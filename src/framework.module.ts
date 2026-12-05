import { type DynamicModule, Global, type MiddlewareConsumer, Module, type NestModule, type InjectionToken, type ModuleMetadata, type OptionalFactoryDependency, type Provider, type Type } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, ApplicationConfig, DiscoveryModule } from '@nestjs/core';
import { CompanyInputPipe } from './tenancy/company-input.js';
import { ErrorAnswerFilter } from './database-errors.js';
import { JwtService } from '@nestjs/jwt';
import { getModelToken, SequelizeModule } from '@nestjs/sequelize';
import { ClsModule } from 'nestjs-cls';
import { AclService } from './acl/acl.service.js';
import { PermissionMeta } from './acl/limits.js';
import { PermissionCatalogService } from './acl/permission-catalog.service.js';
import { PermissionGuard } from './acl/permission.guard.js';
import { Permission } from './acl/permission.model.js';
import { RolePermission } from './acl/role-permission.model.js';
import { Role } from './acl/role.model.js';
import { TableAclSource } from './acl/table-acl.source.js';
import { UserPermissionOverride } from './acl/user-permission-override.model.js';
import { AdminAclService, AdminPermissionMeta } from './admin/admin-acl.service.js';
import { AdminCatalogService } from './admin/admin-catalog.service.js';
import { TableAdminAclSource } from './admin/table-admin-acl.source.js';
import { TableControlAuditSink } from './admin/table-control-audit.sink.js';
import { AdminPermission } from './admin/admin-permission.model.js';
import { AdminRolePermission } from './admin/admin-role-permission.model.js';
import { AdminRole } from './admin/admin-role.model.js';
import { ControlEvent } from './admin/control-event.model.js';
import { EntityEvent } from './audit/entity-event.model.js';
import { TableAuditSink } from './audit/table-audit.sink.js';
import { JwtAuthGuard } from './auth/jwt-auth.guard.js';
import { ClusterBus, LocalBus } from './cluster/cluster-bus.js';
import { RedisBus } from './cluster/redis-bus.js';
import { failFastRedis } from './cluster/redis.js';
import { IDEMPOTENCY_STORE, IdempotencyInterceptor } from './request/idempotency.interceptor.js';
import { IdempotencyStore } from './request/idempotency-store.js';
import { newRequestId, startRequestWork } from './request/request-work.js';
import { RequestWorkInterceptor } from './request/request-work.interceptor.js';
import {
  ACL_SOURCE,
  ADMIN_ACL_SOURCE,
  ADMIN_TOKEN_VALIDATOR,
  PANEL_PARTS,
  CONTROL_AUDIT_SINK,
  type AdminImpl,
  AUDIT_SINK,
  FRAMEWORK_FEATURES,
  PLACEMENT_STORE,
  resolveFeatures,
  TOKEN_VALIDATOR,
  API_KEY_VALIDATOR,
  type FeatureImpl,
  type FrameworkFeatures,
  type ResolvedFeatures,
} from './features.js';
import { FlowDb, SequelizeFlowDb } from './flow/flow-db.js';
import { ScopeRegistry } from './acl/scope-registry.js';
import { RowGuardRegistry } from './crud/row-guard.js';
import { WriteGuard } from './crud/write-guard.js';
import { CacheRules } from './cache/cache-rules.js';
import { FrameworkBoot } from './framework-boot.service.js';
import { RequestLogMiddleware } from './logging/request-log.js';
import { MigrationFiles } from './migrations/migration-files.js';
import { MigrationRunner } from './migrations/migration-runner.js';
import { Notifier } from './notify/notifier.service.js';
import { FRAMEWORK_OPTIONS, type FrameworkOptions } from './options.js';
import { ServiceDispatcher } from './services/dispatcher.js';
import { EventOutbox } from './services/event-outbox.js';
import { EventTransport, LocalEventTransport } from './services/event-transport.js';
import { ControlInbox, TenantInbox } from './services/inbox.model.js';
import { ControlOutbox, TenantOutbox } from './services/outbox.model.js';
import { RedisStreamTransport } from './services/redis-stream-transport.js';
import { RemoteCalls } from './services/remote-calls.js';
import { ServiceClient } from './services/service-client.js';
import { ServicesController } from './services/services.controller.js';
import { ConnectionRegistry } from './tenancy/connection-registry.js';
import { TenantRouting } from './tenancy/control/tenant-routing.model.js';
import { TenantShard } from './tenancy/control/tenant-shard.model.js';
import { TenantLifecycle } from './tenancy/lifecycle.js';
import { CompanyMover } from './tenancy/move/move-company.js';
import { PlacementResolver } from './tenancy/placement.js';
import { SchemaSync } from './tenancy/schema-sync.js';
import { TablePlacementStore } from './tenancy/table-placement.store.js';
import { TenantContextGuard } from './tenancy/tenant-context.guard.js';
import { ControlPlane, TenantDb } from './tenancy/tenant-db.js';
import { TenantRunner } from './tenancy/tenant-runner.js';

/** The framework's own tables, per feature. Only the features a project turns on are registered. */
const FEATURE_MODELS = {
  acl: [Permission, Role, RolePermission, UserPermissionOverride],
  audit: [EntityEvent],
  placement: [TenantRouting, TenantShard],
  services: [ControlInbox, TenantInbox, ControlOutbox, TenantOutbox],
  admin: [AdminPermission, AdminRole, AdminRolePermission, ControlEvent],
};

/** Every model the framework can own, for tools that need the full list. */
export const FRAMEWORK_MODELS = Object.values(FEATURE_MODELS).flat();

/** Always present: tenancy, connections, sign-in verification, tenant context, permission guard. */
const CORE: Provider[] = [
  RequestLogMiddleware,
  ConnectionRegistry,
  MigrationFiles,
  PlacementResolver,
  SchemaSync,
  TenantRunner,
  TenantDb,
  ControlPlane,
  PermissionMeta,
  Notifier,
  JwtAuthGuard,
  TenantContextGuard,
  PermissionGuard,
  FrameworkBoot,
  ScopeRegistry,
  RowGuardRegistry,
  WriteGuard,
  CacheRules,
  { provide: FlowDb, useClass: SequelizeFlowDb },
];

export interface FrameworkAsyncOptions {
  imports?: ModuleMetadata['imports'];
  inject?: Array<InjectionToken | OptionalFactoryDependency>;
  useFactory: (...args: never[]) => FrameworkOptions | Promise<FrameworkOptions>;
  /**
   * What the framework owns and what the project plugs in. Known when the module is built (it
   * decides which tables and providers exist), so it is not part of the async options.
   */
  features?: FrameworkFeatures;
}

/** `'tables'` registers the framework's implementation, a class the project's; both answer `token`. */
function feature<T>(token: symbol, impl: FeatureImpl<T> | undefined, table: Type<T>): Provider[] {
  if (!impl) return [];
  const useClass = impl === 'tables' ? table : impl;
  return [useClass, { provide: token, useExisting: useClass }];
}

/**
 * `features.admin` on the framework's own tables: `true` / `'tables'`, or an `AdminImpl` without `acl` and `audit`
 * (only a `tokenValidator`). An `AdminImpl` with one of `acl` / `audit` but not the other is refused.
 */
const adminTables = (features: ResolvedFeatures): boolean => {
  const admin = features.admin;
  if (!admin) return false;
  if (admin === true || admin === 'tables') return true;
  if (!!admin.acl !== !!admin.audit) throw new Error('features.admin: give both acl and audit (project tables) or neither (framework tables)');
  return !admin.acl;
};

/** The admin side: permissions, audit and, on the framework's tables, the catalog sync. */
export function adminProviders(features: ResolvedFeatures): Provider[] {
  const admin = features.admin;
  if (!admin) return [];
  const own = adminTables(features);
  const impl = typeof admin === 'object' ? admin : undefined;
  const acl = own ? TableAdminAclSource : impl!.acl!;
  const audit = own ? TableControlAuditSink : impl!.audit!;
  const validator = impl?.tokenValidator;
  const panels = Object.entries(impl?.panels ?? {});
  const panelClasses: Type<unknown>[] = [...new Set(panels.flatMap(([, parts]) => [parts.acl as Type<unknown> | undefined, parts.tokenValidator as Type<unknown> | undefined].filter((c): c is Type<unknown> => !!c)))];
  return [
    ...panelClasses,
    {
      provide: PANEL_PARTS,
      useFactory: (...instances: unknown[]) => {
        const of = (cls: unknown) => (cls ? instances[panelClasses.indexOf(cls as Type<unknown>)] : undefined);
        return new Map(panels.map(([name, parts]) => [name, { acl: of(parts.acl), tokenValidator: of(parts.tokenValidator) }]));
      },
      inject: panelClasses,
    },
    ...(validator ? [validator, { provide: ADMIN_TOKEN_VALIDATOR, useExisting: validator }] : []),
    acl,
    { provide: ADMIN_ACL_SOURCE, useExisting: acl },
    audit,
    { provide: CONTROL_AUDIT_SINK, useExisting: audit },
    AdminAclService,
    AdminPermissionMeta,
    ...(own ? [AdminCatalogService] : []),
  ];
}

function modelsOf(features: ResolvedFeatures) {
  return [
    ...(features.acl === 'tables' ? FEATURE_MODELS.acl : []),
    ...(features.audit === 'tables' ? FEATURE_MODELS.audit : []),
    ...(features.placement === 'tables' ? FEATURE_MODELS.placement : []),
    ...(features.services ? FEATURE_MODELS.services : []),
    ...(adminTables(features) ? FEATURE_MODELS.admin : []),
  ];
}

/**
 * The ops framework: tenancy (partition, placement, control plane), sign-in verification, ACL with
 * scopes and limits, audit, and the operations engine. It knows nothing about what the app stores:
 * the app passes its catalog, scopes and token claims in the options and picks, per feature, the
 * framework's tables or its own implementation (`features`). Business rules (period locks,
 * financial years, document numbers, settings) are the project's: see `RowGuard`.
 *
 * Guards run in this order for every route: sign-in, tenant context, permission.
 */
@Global()
@Module({})
export class FrameworkModule implements NestModule {
  /** Request logging for every route (`FrameworkOptions.logging.http`). */
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestLogMiddleware).forRoutes('*path');
  }

  static forRootAsync(options: FrameworkAsyncOptions): DynamicModule {
    const features = resolveFeatures(options.features);
    const managesPlaces = features.schema === 'owned' && features.placement === 'tables';
    const providers: Provider[] = [
      { provide: FRAMEWORK_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] },
      { provide: FRAMEWORK_FEATURES, useValue: features },
      {
        provide: ClusterBus,
        inject: [FRAMEWORK_OPTIONS],
        useFactory: (framework: FrameworkOptions) => (framework.redis ? new RedisBus(framework.redis.url, framework.redis.prefix) : new LocalBus()),
      },
      {
        provide: JwtService,
        inject: [FRAMEWORK_OPTIONS],
        useFactory: (framework: FrameworkOptions) =>
          new JwtService({
            secret: framework.auth.jwtSecret,
            signOptions: {
              expiresIn: (framework.auth.accessTtl ?? '15m') as never,
              ...(framework.auth.issuer ? { issuer: framework.auth.issuer } : {}),
              ...(framework.auth.audience ? { audience: framework.auth.audience } : {}),
            },
          }),
      },
      ...CORE,
      ...feature(ACL_SOURCE, features.acl, TableAclSource),
      ...(features.acl ? [AclService] : []),
      ...(features.acl === 'tables' ? [PermissionCatalogService] : []),
      ...feature(AUDIT_SINK, features.audit, TableAuditSink),
      ...feature(PLACEMENT_STORE, features.placement, TablePlacementStore),
      ...(features.tokenValidator ? [features.tokenValidator, { provide: TOKEN_VALIDATOR, useExisting: features.tokenValidator }] : []),
      ...(features.apiKeys ? [features.apiKeys, { provide: API_KEY_VALIDATOR, useExisting: features.apiKeys }] : []),
      ...adminProviders(features),
      ...(features.services
        ? [
            {
              provide: EventTransport,
              inject: [FRAMEWORK_OPTIONS],
              useFactory: (framework: FrameworkOptions) => (framework.redis ? new RedisStreamTransport(framework.redis.url, { prefix: framework.redis.prefix }) : new LocalEventTransport()),
            },
            ServiceDispatcher,
            RemoteCalls,
            ServiceClient,
            EventOutbox,
          ]
        : []),
      ...(managesPlaces
        ? [
            TenantLifecycle,
            CompanyMover,
            {
              provide: MigrationRunner,
              inject: [
                ConnectionRegistry,
                SchemaSync,
                MigrationFiles,
                getModelToken(TenantRouting),
                FRAMEWORK_OPTIONS,
                TenantRunner,
                { token: AdminCatalogService, optional: true },
                { token: PermissionCatalogService, optional: true },
              ],
              useFactory: (
                registry: ConnectionRegistry,
                schemas: SchemaSync,
                files: MigrationFiles,
                routing: typeof TenantRouting,
                framework: FrameworkOptions,
                runner: TenantRunner,
                admin?: AdminCatalogService,
                tenant?: PermissionCatalogService,
              ) => new MigrationRunner(registry, schemas, files, routing, framework, { admin, tenant, runner }),
            },
          ]
        : []),
      // The company is the token's on every endpoint: the check on handler arguments runs as the first
      // global pipe. Added while the app is created, so it comes before the app's own useGlobalPipes
      // (validation would otherwise drop a body's companyId before it is seen).
      { provide: CompanyInputPipe, inject: [ApplicationConfig, FRAMEWORK_OPTIONS], useFactory: (config: ApplicationConfig, options: FrameworkOptions) => { const pipe = new CompanyInputPipe((options.payloads?.strict ?? 'error') === 'error'); config.addGlobalPipe(pipe); return pipe; } },
      { provide: APP_GUARD, useExisting: JwtAuthGuard },
      { provide: APP_GUARD, useExisting: TenantContextGuard },
      { provide: APP_GUARD, useExisting: PermissionGuard },
      // Each request's slot and kind (read / write) once its route is known, then idempotent saves (in this order).
      {
        provide: IDEMPOTENCY_STORE,
        inject: [FRAMEWORK_OPTIONS],
        useFactory: (framework: FrameworkOptions) => (framework.idempotency?.redis ? new IdempotencyStore(failFastRedis(framework.idempotency.redis.url, 'idempotency'), framework.idempotency.ttlMs) : null),
      },
      { provide: APP_INTERCEPTOR, useClass: RequestWorkInterceptor },
      { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
      // Database refusals as answers the user can act on; anything unexpected as a 500 with a reference.
      { provide: APP_FILTER, useClass: ErrorAnswerFilter },
    ];
    const exported = providers.flatMap((p) => (typeof p === 'function' ? [p] : 'provide' in p && p.provide !== APP_GUARD && p.provide !== APP_FILTER && p.provide !== APP_INTERCEPTOR ? [p.provide] : []));
    return {
      module: FrameworkModule,
      global: true,
      imports: [
        // Every HTTP request's context: its id (hex, tagged on its queries) and its work (abort signal, slot; request-work.ts).
        ClsModule.forRoot({ global: true, middleware: { mount: true, generateId: true, idGenerator: newRequestId, setup: startRequestWork } }),
        DiscoveryModule,
        SequelizeModule.forFeature(modelsOf(features)),
        ...(options.imports ?? []),
      ],
      controllers: features.services ? [ServicesController] : [],
      providers,
      exports: [...new Set(exported), SequelizeModule],
    };
  }
}
