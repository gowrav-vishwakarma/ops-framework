/** `@ops/framework/realtime`: the socket server and company change versions (needs the `socket.io` package). */
export { RealtimeModule, type RealtimeAsyncOptions } from './realtime/realtime.module.js';
export { Realtime, realtimeSessionKey } from './realtime/realtime.service.js';
export { RealtimeServer, ENDED } from './realtime/realtime.server.js';
export { CompanyVersions } from './realtime/company-versions.js';
export { changePaths } from './realtime/change-rules.js';
export { MemoryRealtimeStore, RedisRealtimeStore, type RealtimeStore } from './realtime/realtime-store.js';
export {
  COMPANY_VERSION_HEADER,
  REALTIME_OPTIONS,
  rooms,
  type CompanyChange,
  type RealtimeChangeRule,
  type RealtimeIntent,
  type RealtimeNamespace,
  type RealtimeOptions,
  type RealtimeSession,
  type RealtimeSocket,
} from './realtime/realtime.types.js';
