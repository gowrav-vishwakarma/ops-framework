import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ClusterBus } from '../cluster/cluster-bus.js';
import { REALTIME_STORE } from './realtime.tokens.js';
import type { RealtimeStore } from './realtime-store.js';
import type { CompanyChange } from './realtime.types.js';

const TOPIC = 'framework:realtime:version';
/** A process's copy of a version is trusted this long without a bus message (a lost message heals by then). */
const FRESH_MS = 60_000;

/**
 * Each company's version: raised once per committed change a change rule reports, carried on every response
 * (`X-Company-Version`) so a client that missed the socket message (offline, asleep, disconnected) still sees it,
 * and asks `GET /realtime/changes?since=` what changed. Read from this process's copy; Redis on a miss.
 */
@Injectable()
export class CompanyVersions implements OnModuleDestroy {
  private readonly known = new Map<number, { version: number; at: number }>();
  private readonly unsubscribe: () => void;

  constructor(
    @Inject(REALTIME_STORE) private readonly store: RealtimeStore,
    private readonly bus: ClusterBus,
  ) {
    this.unsubscribe = bus.subscribe<{ companyId: number; version: number }>(TOPIC, ({ companyId, version }) => {
      const current = this.known.get(companyId);
      if (!current || current.version < version) this.known.set(companyId, { version, at: Date.now() });
    });
  }

  onModuleDestroy(): void {
    this.unsubscribe();
  }

  async current(companyId: number): Promise<number> {
    const held = this.known.get(companyId);
    if (held && Date.now() - held.at < FRESH_MS) return held.version;
    const version = await this.store.version(companyId);
    this.known.set(companyId, { version, at: Date.now() });
    return version;
  }

  /** Logs a change and tells every process its new version; answers the logged change. */
  async record(companyId: number, change: Omit<CompanyChange, 'version'>): Promise<CompanyChange> {
    const version = await this.store.record(companyId, change);
    this.known.set(companyId, { version, at: Date.now() });
    await this.bus.publish(TOPIC, { companyId, version });
    return { ...change, version };
  }

  since(companyId: number, version: number) {
    return this.store.changesSince(companyId, version);
  }
}
