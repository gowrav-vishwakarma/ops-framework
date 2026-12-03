import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it, vi } from 'vitest';
import type { AdminTokenValidator } from '../features.js';
import type { FrameworkOptions } from '../options.js';
import { MAIN_PANEL, type AdminUser, type AuthUser } from './auth-user.js';
import { AdminRoutes } from './decorators.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

const SECRET = 'admin-token-spec';
const jwt = new JwtService({ secret: SECRET });
/** A project whose admin tokens are named by their own claims (Ankpal: `role: 'admin'` with an `employeeId`). */
const options = {
  auth: {
    jwtSecret: SECRET,
    userClaims: (c: Record<string, unknown>) => ({ id: 1, companyId: Number(c.companyId) }) as unknown as AuthUser,
    tokenKind: (c: Record<string, unknown>) => (c.role === 'admin' && typeof c.employeeId === 'number' ? 'admin' : c.companyId != null ? 'access' : 'login'),
  },
  admin: {
    catalog: [],
    userClaims: (c: Record<string, unknown>) => ({ id: Number(c.employeeId), name: 'a', kind: 'admin', roleId: null, aclVersion: 0, extra: {} }) as unknown as AdminUser,
    // Another panel: its tokens by their own claims.
    panels: { partner: { matches: (c: Record<string, unknown>) => c.role === 'partner', userClaims: (c: Record<string, unknown>) => ({ id: Number(c.employeeId), name: 'p', kind: 'partner', roleId: null, aclVersion: 0, extra: { partnerId: c.partnerId } }) as unknown as AdminUser } },
  },
} as unknown as FrameworkOptions;

class CompanyRoutes {
  list() {}
}
@AdminRoutes()
class AdminSide {
  list() {}
}

@AdminRoutes('partner')
class PartnerSide {
  list() {}
}
@AdminRoutes(MAIN_PANEL, 'partner')
class BothPanels {
  list() {}
}

function ctx(type: typeof CompanyRoutes | typeof AdminSide, token: string) {
  const request: Record<string, any> = { headers: { authorization: `Bearer ${token}` } };
  const context = { getHandler: () => type.prototype.list, getClass: () => type, switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
  return { context, request };
}
const guard = (validator?: AdminTokenValidator, partnerValidator?: AdminTokenValidator) =>
  new JwtAuthGuard(new Reflector(), jwt, options, undefined, validator, new Map([['partner', { tokenValidator: partnerValidator }]]));

describe('admin tokens', () => {
  it('only on admin routes; a company token is refused there', async () => {
    const admin = await jwt.signAsync({ sub: 5, employeeId: 5, role: 'admin', email: 'a@x' });
    const company = await jwt.signAsync({ companyId: 7, role: 'owner' });
    expect(await guard().canActivate(ctx(AdminSide, admin).context)).toBe(true);
    await expect(guard().canActivate(ctx(CompanyRoutes, admin).context)).rejects.toThrow('An admin token cannot open company data');
    await expect(guard().canActivate(ctx(AdminSide, company).context)).rejects.toThrow('Admin sign-in required');
  });

  it("the project's validator runs for every admin request: refuses a revoked session, adds to the admin", async () => {
    const validator: AdminTokenValidator = {
      validate: (claims) => (claims.jti === 'revoked' ? Promise.reject(new UnauthorizedException('Session revoked')) : Promise.resolve({ extra: { checked: true } })),
    };
    const ok = ctx(AdminSide, await jwt.signAsync({ employeeId: 5, role: 'admin' }, { jwtid: 'current' }));
    expect(await guard(validator).canActivate(ok.context)).toBe(true);
    expect(ok.request.admin).toMatchObject({ id: 5, extra: { checked: true } });
    const revoked = await jwt.signAsync({ employeeId: 5, role: 'admin' }, { jwtid: 'revoked' });
    await expect(guard(validator).canActivate(ctx(AdminSide, revoked).context)).rejects.toThrow('Session revoked');
  });

  it('each control-plane panel opens only the routes naming it; no names is the main admin panel only; each panel its own session check', async () => {
    const admin = await jwt.signAsync({ employeeId: 5, role: 'admin' });
    const partner = await jwt.signAsync({ employeeId: 9, partnerId: 4, role: 'partner' });
    const adminCheck = vi.fn(() => Promise.resolve());
    const partnerCheck = vi.fn(() => Promise.resolve({ extra: { partnerId: 4, checked: true } }));
    const opens = async (type: typeof AdminSide, token: string) => {
      const { context, request } = ctx(type, token);
      return guard({ validate: adminCheck }, { validate: partnerCheck }).canActivate(context).then(() => request.admin as AdminUser, (error: Error) => error.message);
    };
    expect([await opens(AdminSide, admin), await opens(PartnerSide, admin), await opens(BothPanels, admin)]).toEqual([expect.objectContaining({ id: 5 }), 'This sign-in cannot open this page', expect.objectContaining({ id: 5 })]);
    expect([await opens(AdminSide, partner), await opens(PartnerSide, partner), await opens(BothPanels, partner)]).toEqual([
      'This sign-in cannot open this page',
      expect.objectContaining({ id: 9, panel: 'partner', extra: { partnerId: 4, checked: true } }),
      expect.objectContaining({ id: 9, panel: 'partner' }),
    ]);
    // A refused panel never reaches a session check; each panel's tokens reach only their own.
    expect([adminCheck.mock.calls.length, partnerCheck.mock.calls.length]).toEqual([2, 2]);
  });
});
