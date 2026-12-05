import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ClusterBus } from '../cluster/cluster-bus.js';
import { rooms } from './realtime.types.js';

/** The bus topic every process's socket server delivers from. */
export const REALTIME_TOPIC = 'framework:realtime';

export type RealtimeMessage =
  | { kind: 'emit'; namespace: string; rooms: string[]; except?: string[]; event: string; payload: unknown }
  | { kind: 'end'; rooms: string[]; reason: string };

/** The key naming one sign-in (its token): `Realtime.endSessions({ sessionKeys })` closes that sign-in's sockets. */
export function realtimeSessionKey(token: string): string {
  return createHash('sha256').update(token).digest('base64url').slice(0, 32);
}

/**
 * Sends to signed-in users of a company, whichever process holds their sockets (through the cluster bus). Send from
 * `c.afterCommit` so nobody hears of a change that was rolled back. Messages are hints: the client reloads what it
 * shows over HTTP, so a message lost while someone was away costs nothing (the company version catches it up).
 */
@Injectable()
export class Realtime {
  constructor(private readonly bus: ClusterBus) {}

  toCompany(companyId: number, namespace: string, event: string, payload: unknown, options: { exceptUser?: number } = {}): Promise<void> {
    const except = options.exceptUser ? [rooms.user(companyId, options.exceptUser)] : undefined;
    return this.toRooms(namespace, [rooms.company(companyId)], event, payload, except);
  }

  toUsers(companyId: number, userIds: readonly number[], namespace: string, event: string, payload: unknown): Promise<void> {
    return this.toRooms(namespace, userIds.map((id) => rooms.user(companyId, id)), event, payload);
  }

  toBranches(companyId: number, branchIds: readonly number[], namespace: string, event: string, payload: unknown): Promise<void> {
    return this.toRooms(namespace, branchIds.map((id) => rooms.branch(companyId, id)), event, payload);
  }

  async toRooms(namespace: string, to: readonly string[], event: string, payload: unknown, except?: readonly string[]): Promise<void> {
    if (!to.length) return;
    await this.bus.publish<RealtimeMessage>(REALTIME_TOPIC, { kind: 'emit', namespace, rooms: [...to], ...(except?.length ? { except: [...except] } : {}), event, payload });
  }

  /**
   * Closes sockets whose sign-in ended (revoked, removed from the company, blocked): a whole company, some of its
   * users (company user ids or platform ids), or some sign-ins. Each socket hears `session.ended` with `reason` first.
   */
  async endSessions(
    match: { companyId: number; userIds?: readonly number[]; platformUserIds?: readonly number[] } | { sessionKeys: readonly string[] },
    reason: string,
  ): Promise<void> {
    let to: string[];
    if ('sessionKeys' in match) to = match.sessionKeys.map(rooms.session);
    else if (match.userIds || match.platformUserIds)
      to = [...(match.userIds ?? []).map((id) => rooms.user(match.companyId, id)), ...(match.platformUserIds ?? []).map((id) => rooms.account(match.companyId, id))];
    else to = [rooms.company(match.companyId)];
    if (!to.length) return;
    await this.bus.publish<RealtimeMessage>(REALTIME_TOPIC, { kind: 'end', rooms: to, reason });
  }
}
