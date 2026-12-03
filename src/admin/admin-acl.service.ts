import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { PermissionMeta } from '../acl/limits.js';
import type { EffectivePermissions } from '../acl/acl.service.js';
import type { AdminUser } from '../auth/auth-user.js';
import { BUS_TOPICS, ClusterBus } from '../cluster/cluster-bus.js';
import { ADMIN_ACL_SOURCE, PANEL_PARTS, type AdminAclSource, type PanelParts } from '../features.js';
import { MAIN_PANEL } from '../auth/auth-user.js';

/** The admin side's own limits and hidden permissions; codes may repeat tenant ones without clashing. */
@Injectable()
export class AdminPermissionMeta extends PermissionMeta {}

const TTL_MS = 60_000;

/**
 * An admin's permissions, from the admin permission source (`features.admin`: the framework's tables or the
 * project's own, `AdminAclSource`). Cached per process for a minute,
 * keyed by admin, role and the role's ACL version (in the token), so a role edit takes effect on the
 * next sign-in; `forget` drops the cache in every process at once.
 */
@Injectable()
export class AdminAclService implements OnModuleInit {
  private readonly cache = new Map<string, { at: number; value: EffectivePermissions }>();

  constructor(
    @Inject(ADMIN_ACL_SOURCE) private readonly source: AdminAclSource,
    @Optional() private readonly bus?: ClusterBus,
    @Optional() @Inject(PANEL_PARTS) private readonly panels?: PanelParts,
  ) {}

  onModuleInit(): void {
    this.bus?.subscribe(BUS_TOPICS.adminAcl, () => this.cache.clear());
  }

  async effective(admin: AdminUser): Promise<EffectivePermissions> {
    const panel = admin.panel ?? MAIN_PANEL;
    // Another panel's people: that panel's source only (none: no permission), never the main panel's.
    const source = panel === MAIN_PANEL ? this.source : this.panels?.get(panel)?.acl;
    if (!source) return new Map();
    const key = `${panel}:${admin.id}:${admin.roleId ?? 0}:${admin.aclVersion}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    const value = await source.load(admin);
    if (this.cache.size > 2_000) this.cache.clear();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  /** After a role's grants change, in every process. */
  forget(): void {
    this.cache.clear();
    void this.bus?.publish(BUS_TOPICS.adminAcl, {});
  }
}

