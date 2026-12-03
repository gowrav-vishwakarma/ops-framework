import { Op } from 'sequelize';
import { describe, expect, it } from 'vitest';
import type { AdminUser, ReqCtx } from '../auth/auth-user.js';
import { allScope } from '../acl/scopes.js';
import { ControlCrudService } from './control-crud.service.js';

/** A control service as boot leaves it (options read, scopes resolved), without Nest. */
function service(wall?: (ctx: ReqCtx<AdminUser>, model: unknown) => unknown) {
  const svc = Object.create(ControlCrudService.prototype) as Record<string, unknown> & { scopeWhere(ctx: ReqCtx<AdminUser>): unknown };
  Object.assign(svc, { model: { name: 'Lead' }, partyFields: [], scopeMap: new Map([['all', allScope]]), frameworkOptions: { admin: { catalog: [], userClaims: () => ({}), ...(wall ? { wall } : {}) } } });
  return svc;
}
const ctx = (panel?: string) => ({ user: { id: 3, name: 'x', kind: 'admin', ...(panel ? { panel } : {}), roleId: null, aclVersion: 0, extra: { partnerId: 9 } }, scope: 'all', limits: {} }) as ReqCtx<AdminUser>;

describe("the control plane's wall (FrameworkOptions.admin.wall)", () => {
  it("narrows every read and write of the caller whatever its grant's scope; no wall, no narrowing", () => {
    const wall = (c: ReqCtx<AdminUser>, model: unknown) => (c.user.panel === 'partner' ? { partnerId: c.user.extra.partnerId, model: (model as { name: string }).name } : null);
    expect(service(wall).scopeWhere(ctx('partner'))).toEqual({ partnerId: 9, model: 'Lead' });
    expect(service(wall).scopeWhere(ctx())).toEqual({});
    expect(service().scopeWhere(ctx('partner'))).toEqual({});
  });

  it('goes with the grant scope, both applied', () => {
    const svc = service(() => ({ partnerId: 9 }));
    (svc.scopeMap as Map<string, unknown>).set('own', { id: 'own', label: 'own', where: () => ({ createdById: 3 }) });
    expect(svc.scopeWhere({ ...ctx('partner'), scope: 'own' })).toEqual({ [Op.and]: [{ partnerId: 9 }, { createdById: 3 }] });
  });
});
