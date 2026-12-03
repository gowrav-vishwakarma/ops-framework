import { describe, expect, it, vi } from 'vitest';
import type { AdminUser } from '../auth/auth-user.js';
import type { AdminAclSource } from '../features.js';
import { AdminAclService } from './admin-acl.service.js';

const grant = (code: string) => new Map([[code, { scope: 'all' as const, limits: {} }]]);
const user = (id: number, panel?: string) => ({ id, name: 'x', kind: 'x', roleId: null, aclVersion: 0, extra: {}, ...(panel ? { panel } : {}) }) as AdminUser;

describe("each control-plane panel's permissions (features.admin.panels)", () => {
  it("come from the panel's own source; a panel without one holds none; the main source never answers another panel", async () => {
    const main: AdminAclSource = { load: vi.fn(() => Promise.resolve(grant('License.view'))) };
    const partners: AdminAclSource = { load: vi.fn(() => Promise.resolve(grant('PartnerPanel.leads.list'))) };
    const acl = new AdminAclService(main, undefined, new Map([['partner', { acl: partners }], ['reseller', {}]]));
    expect([...(await acl.effective(user(5))).keys()]).toEqual(['License.view']);
    // The same id on another panel is another person's cache entry.
    expect([...(await acl.effective(user(5, 'partner'))).keys()]).toEqual(['PartnerPanel.leads.list']);
    expect((await acl.effective(user(5, 'reseller'))).size).toBe(0);
    expect(main.load).toHaveBeenCalledTimes(1);
  });
});
