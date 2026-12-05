import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { redisConnection } from '../cluster/redis.js';
import { FRAMEWORK_OPTIONS, type FrameworkOptions } from '../options.js';
import { RealtimeChangeRules } from './change-rules.js';
import { CompanyVersions } from './company-versions.js';
import { RealtimeController } from './realtime.controller.js';
import { RealtimeServer } from './realtime.server.js';
import { Realtime } from './realtime.service.js';
import { MemoryRealtimeStore, RedisRealtimeStore, type RealtimeStore } from './realtime-store.js';
import { REALTIME_STORE } from './realtime.tokens.js';
import { REALTIME_OPTIONS, type RealtimeOptions } from './realtime.types.js';
import { CompanyVersionHeader } from './version-header.interceptor.js';

export interface RealtimeAsyncOptions {
  imports?: DynamicModule['imports'];
  inject?: unknown[];
  useFactory(...args: any[]): RealtimeOptions | Promise<RealtimeOptions>;
}

const store: Provider = {
  provide: REALTIME_STORE,
  inject: [FRAMEWORK_OPTIONS, REALTIME_OPTIONS],
  useFactory: (framework: FrameworkOptions, options: RealtimeOptions): RealtimeStore => {
    const log = { size: options.changeLog?.size ?? 50, ttlSeconds: options.changeLog?.ttlSeconds ?? 7 * 24 * 3600 };
    return framework.redis ? new RedisRealtimeStore(redisConnection(framework.redis.url, 'realtime'), options.prefix ?? `${framework.redis.prefix ?? ''}ops:rt:`, log) : new MemoryRealtimeStore(log.size);
  },
};

/**
 * Realtime for signed-in company users (`@ops/framework/realtime`; needs the `socket.io` package): a socket server on
 * the app's HTTP server with one path per concern, tickets, server-picked rooms, delivery across processes, and
 * company versions with change rules. Import it after `FrameworkModule`.
 */
@Module({})
export class RealtimeModule {
  static forRootAsync(options: RealtimeAsyncOptions): DynamicModule {
    return {
      module: RealtimeModule,
      global: true,
      imports: options.imports ?? [],
      controllers: [RealtimeController],
      providers: [
        { provide: REALTIME_OPTIONS, useFactory: options.useFactory, inject: (options.inject ?? []) as never[] },
        store,
        Realtime,
        CompanyVersions,
        RealtimeChangeRules,
        RealtimeServer,
        { provide: APP_INTERCEPTOR, useClass: CompanyVersionHeader },
      ],
      exports: [Realtime, CompanyVersions, RealtimeServer],
    };
  }

  static forRoot(options: RealtimeOptions): DynamicModule {
    return RealtimeModule.forRootAsync({ useFactory: () => options });
  }
}
