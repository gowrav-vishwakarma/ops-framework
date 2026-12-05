import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { currentActor } from '../auth/actor.js';
import { CacheRules, type CompanyWrites, type RowWrite } from '../cache/cache-rules.js';
import { CompanyVersions } from './company-versions.js';
import { Realtime } from './realtime.service.js';
import { REALTIME_OPTIONS, type RealtimeChangeRule, type RealtimeOptions } from './realtime.types.js';

/** A committed write's paths as `Model.path`, or `Model` when the write named no attribute (create, delete, bulk). */
export function changePaths(rows: readonly RowWrite[]): string[] {
  const out = new Set<string>();
  for (const row of rows) {
    if (row.op === 'update' && row.paths) row.paths.forEach((path) => out.add(`${row.model}.${path}`));
    else out.add(row.model);
  }
  return [...out];
}

/**
 * Turns the project's change rules into write rules (`CacheRules.register`): after a transaction that wrote their
 * models commits, each touched company gets one logged change (version raised) and one message on the rule's
 * namespace. An update that changed nothing is not a change.
 */
@Injectable()
export class RealtimeChangeRules implements OnModuleInit {
  private readonly logger = new Logger('RealtimeChanges');

  constructor(
    private readonly writes: CacheRules,
    private readonly versions: CompanyVersions,
    private readonly realtime: Realtime,
    @Inject(REALTIME_OPTIONS) private readonly options: RealtimeOptions,
  ) {}

  onModuleInit(): void {
    for (const rule of this.options.changeRules ?? []) {
      this.writes.register({
        id: `realtime:${rule.id}`,
        models: rule.models,
        ...(rule.companyOf ? { companyOf: rule.companyOf } : {}),
        details: true,
        run: (writes, get) => this.report(rule, writes, get),
      });
    }
  }

  async report(rule: RealtimeChangeRule, writes: readonly CompanyWrites[], get: <T>(token: unknown) => T): Promise<void> {
    const actor = currentActor();
    const by = actor?.kind === 'company' ? actor.id : undefined;
    for (const { companyId, rows } of writes) {
      const paths = changePaths(rows);
      if (!paths.length) continue;
      const level = rule.level?.(paths, rows) ?? 'inform';
      const change = await this.versions.record(companyId, { rule: rule.id, level, paths, ...(by ? { by } : {}), at: new Date().toISOString() });
      await this.realtime.toCompany(companyId, rule.namespace ?? 'ws-company', rule.event ?? 'company.changed', change);
      await Promise.resolve(rule.after?.({ ...change, companyId }, get)).catch((error: unknown) => this.logger.warn(`Change rule ${rule.id} after-work failed: ${String(error)}`));
    }
  }
}
