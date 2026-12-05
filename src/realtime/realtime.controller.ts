import { randomBytes } from 'node:crypto';
import { BadRequestException, Controller, ForbiddenException, Get, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from '../auth/auth-user.js';
import { CompanyVersions } from './company-versions.js';
import { realtimeSessionKey } from './realtime.service.js';
import { REALTIME_STORE } from './realtime.tokens.js';
import type { RealtimeStore } from './realtime-store.js';
import { REALTIME_OPTIONS, type RealtimeOptions, type RealtimeSession } from './realtime.types.js';

type SignedIn = Request & { user?: AuthUser };

function companyUser(req: SignedIn): AuthUser {
  const user = req.user;
  if (!user?.companyId || !user.id) throw new ForbiddenException('Realtime is for a company sign-in');
  return user;
}

/** A company sign-in's door to the socket server, and what changed while it was away. */
@Controller('realtime')
export class RealtimeController {
  constructor(
    @Inject(REALTIME_OPTIONS) private readonly options: RealtimeOptions,
    @Inject(REALTIME_STORE) private readonly store: RealtimeStore,
    private readonly versions: CompanyVersions,
  ) {}

  /** A one-time ticket (30 s) to open the socket connection with; the token itself never goes to the socket server. */
  @Post('ticket')
  @HttpCode(200)
  async ticket(@Req() req: SignedIn) {
    const user = companyUser(req);
    const bearer = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const session: RealtimeSession = {
      companyId: Number(user.companyId),
      userId: Number(user.id),
      platformUserId: Number(user.platformUserId),
      branchIds: (user.branchIds ?? []).map(Number),
      role: (user as AuthUser & { role?: string | null }).role ?? null,
      sessionKey: realtimeSessionKey(bearer),
      ...(this.options.extra ? { extra: this.options.extra(user) } : {}),
    };
    const ticket = randomBytes(24).toString('base64url');
    await this.store.putTicket(ticket, session, this.options.ticketTtlMs ?? 30_000);
    return { ticket, path: this.options.path ?? '/api/ws', namespaces: this.options.namespaces.map((n) => n.name), version: await this.versions.current(session.companyId) };
  }

  /** The company's changes after `since` (the version the client holds); `complete: false` means reload everything. */
  @Get('changes')
  changes(@Req() req: SignedIn, @Query('since') since?: string) {
    const version = Number(since ?? 0);
    if (!Number.isInteger(version) || version < 0) throw new BadRequestException('since must be a version number');
    return this.versions.since(Number(companyUser(req).companyId), version);
  }
}
