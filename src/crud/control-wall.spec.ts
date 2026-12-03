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
    const wall = (c: ReqCtx<AdminUser>, model: unknown) => (c.user.id === 3 ? { createdFor: c.user.id, model: (model as { name: string }).name } : null);
    expect(service(wall).scopeWhere(ctx())).toEqual({ createdFor: 3, model: 'Lead' });
    expect(service(() => null).scopeWhere(ctx())).toEqual({});
    expect(service().scopeWhere(ctx())).toEqual({});
  });

  it('goes with the grant scope, both applied', () => {
    const svc = service(() => ({ partnerId: 9 }));
    (svc.scopeMap as Map<string, unknown>).set('own', { id: 'own', label: 'own', where: () => ({ createdById: 3 }) });
    expect(svc.scopeWhere({ ...ctx(), scope: 'own' })).toEqual({ [Op.and]: [{ partnerId: 9 }, { createdById: 3 }] });
  });

  it("a panel's sign-in gets its panel's wall, never the main panel's", () => {
    const svc = service(() => ({ main: true }));
    (svc.frameworkOptions as { admin: Record<string, unknown> }).admin.panels = { partner: { matches: () => true, userClaims: () => ({}), wall: () => ({ partnerId: 9 }) }, bare: { matches: () => false, userClaims: () => ({}) } };
    expect(svc.scopeWhere(ctx())).toEqual({ main: true });
    expect(svc.scopeWhere(ctx('partner'))).toEqual({ partnerId: 9 });
    expect(svc.scopeWhere(ctx('bare'))).toEqual({});
  });

  it('a create or update that would leave its records outside the wall is refused (403); inside, or no wall, it goes on', async () => {
    const svc = service(() => ({ partnerId: 9 }));
    let inside = 1;
    const counted: unknown[] = [];
    Object.assign(svc, { label: 'Lead', model: { name: 'Lead', count: (options: unknown) => (counted.push(options), Promise.resolve(inside)) } });
    const keep = (ids: number[]) => (svc as unknown as { keepInsideWall(ctx: unknown, ids: number[], t: unknown): Promise<void> }).keepInsideWall(ctx(), ids, {});
    await expect(keep([4])).resolves.toBeUndefined();
    inside = 1;
    await expect(keep([4, 5])).rejects.toThrow('This lead would be outside what you can reach');
    expect(counted).toHaveLength(2);
    const none = service(() => null) as unknown as { keepInsideWall(ctx: unknown, ids: number[], t: unknown): Promise<void> };
    await expect(none.keepInsideWall(ctx(), [4], {})).resolves.toBeUndefined();
  });
});
