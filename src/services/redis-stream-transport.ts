import { Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { hostname } from 'node:os';
import { redisConnection } from '../cluster/redis.js';
import type { Subscription } from './dispatcher.js';
import type { EventEnvelope } from './envelope.js';
import { EventTransport, type Deliver } from './event-transport.js';

/** The dead stream's name (under the deployment's `redis.prefix`). */
export const DEAD_STREAM = 'ops:events:dead';
/** Approximate cap per stream; consumers are expected to keep up. */
const MAX_LEN = 100_000;
/** A message unacknowledged this long is taken over by another consumer of its group. */
const CLAIM_IDLE_MS = 60_000;
/** After this many deliveries a message goes to the dead stream for a human to look at. */
const MAX_DELIVERIES = 10;

type Entry = [id: string, fields: string[]];

/**
 * Events over Redis Streams, one stream per contract. Each subscriber method is a consumer group,
 * so it gets every event once across all its replicas; the replicas are its consumers. A message
 * is acknowledged after the subscriber's transaction commits. One that a crashed or failing
 * consumer left unacknowledged is claimed again after `CLAIM_IDLE_MS`, and parked on
 * `ops:events:dead` after `MAX_DELIVERIES`.
 */
export class RedisStreamTransport extends EventTransport {
  readonly name = 'redis-streams';
  private readonly logger = new Logger('RedisStreams');
  private readonly writer: Redis;
  private readonly reader: Redis;
  private readonly consumer = `${hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  private running = false;
  private loop: Promise<void> | null = null;

  private readonly pollMs: number;
  private readonly claimIdleMs: number;

  private readonly prefix: string;
  private readonly dead: string;

  /** `prefix`: the deployment's (`redis.prefix`), before every stream name, so environments sharing a Redis stay apart. */
  constructor(url: string, options: { pollMs?: number; claimIdleMs?: number; prefix?: string } = {}) {
    super();
    this.prefix = options.prefix ?? '';
    this.dead = `${this.prefix}${DEAD_STREAM}`;
    this.pollMs = options.pollMs ?? 200;
    this.claimIdleMs = options.claimIdleMs ?? CLAIM_IDLE_MS;
    this.writer = redisConnection(url, 'events-writer');
    this.reader = redisConnection(url, 'events-reader');
  }

  private streamOf(contract: string): string {
    return `${this.prefix}ops:events:${contract}`;
  }

  async publish(envelope: EventEnvelope): Promise<void> {
    await this.writer.xadd(this.streamOf(envelope.contract), 'MAXLEN', '~', MAX_LEN, '*', 'e', JSON.stringify(envelope));
  }

  async start(subscriptions: Subscription[], deliver: Deliver): Promise<void> {
    if (subscriptions.length === 0) return;
    for (const subscription of subscriptions) await this.ensureGroup(subscription, '$');
    this.running = true;
    this.loop = this.run(subscriptions, deliver);
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loop?.catch(() => undefined);
    this.reader.disconnect();
    this.writer.disconnect();
  }

  /**
   * The subscriber's consumer group on its stream (made with the stream). At start it reads from new events on (`$`).
   * Made again from the stream's start (`0`) when Redis lost it (a restart without persistence, an eviction): the stream
   * then holds only events published since, none of them read, so none is lost. Another replica making it first is fine.
   */
  private async ensureGroup(subscription: Subscription, from: '$' | '0'): Promise<void> {
    await this.writer.xgroup('CREATE', this.streamOf(subscription.contract.name), subscription.id, from, 'MKSTREAM').catch((error: Error) => {
      if (!error.message.includes('BUSYGROUP')) throw error;
    });
  }

  private async run(subscriptions: Subscription[], deliver: Deliver): Promise<void> {
    let lastClaim = 0;
    while (this.running) {
      let handled = 0;
      try {
        const claim = Date.now() - lastClaim > this.claimIdleMs / 2;
        if (claim) lastClaim = Date.now();
        for (const subscription of subscriptions) {
          try {
            if (claim) handled += await this.reclaim(subscription, deliver);
            const reply = (await this.reader.xreadgroup('GROUP', subscription.id, this.consumer, 'COUNT', 50, 'STREAMS', this.streamOf(subscription.contract.name), '>')) as Array<[string, Entry[]]> | null;
            for (const [, entries] of reply ?? []) for (const entry of entries) handled += await this.handle(subscription, entry, deliver);
          } catch (error) {
            // Redis lost the stream and its group: make them again, then read on (else NOGROUP for ever).
            if (!(error instanceof Error) || !error.message.includes('NOGROUP')) throw error;
            this.logger.warn(`${subscription.id}: consumer group gone from Redis (restart or eviction); made again`);
            await this.ensureGroup(subscription, '0');
          }
        }
      } catch (error) {
        if (this.running) this.logger.error(`Event loop: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (handled === 0 && this.running) await new Promise((resolve) => setTimeout(resolve, this.pollMs));
    }
  }

  /** Takes over messages another consumer of the group left unacknowledged. */
  private async reclaim(subscription: Subscription, deliver: Deliver): Promise<number> {
    const stream = this.streamOf(subscription.contract.name);
    const [, entries] = (await this.reader.xautoclaim(stream, subscription.id, this.consumer, this.claimIdleMs, '0-0', 'COUNT', 50)) as [string, Entry[]];
    let handled = 0;
    for (const entry of entries) {
      const pending = (await this.reader.xpending(stream, subscription.id, entry[0], entry[0], 1)) as Array<[string, string, number, number]>;
      if ((pending[0]?.[3] ?? 0) > MAX_DELIVERIES) {
        await this.writer.xadd(this.dead, 'MAXLEN', '~', MAX_LEN, '*', 'group', subscription.id, 'stream', stream, 'e', entry[1][1] ?? '');
        await this.reader.xack(stream, subscription.id, entry[0]);
        this.logger.error(`Event ${entry[0]} for ${subscription.id} parked on ${this.dead} after ${MAX_DELIVERIES} deliveries`);
        continue;
      }
      handled += await this.handle(subscription, entry, deliver);
    }
    return handled;
  }

  private async handle(subscription: Subscription, [id, fields]: Entry, deliver: Deliver): Promise<number> {
    const envelope = JSON.parse(fields[1] ?? '{}') as EventEnvelope;
    if (envelope.event !== subscription.event) {
      await this.reader.xack(this.streamOf(subscription.contract.name), subscription.id, id);
      return 0;
    }
    try {
      await deliver(subscription, envelope);
      await this.reader.xack(this.streamOf(subscription.contract.name), subscription.id, id);
    } catch (error) {
      this.logger.warn(`${subscription.id} failed on ${envelope.contract}.${envelope.event} ${envelope.id}; retried later: ${error instanceof Error ? error.message : String(error)}`);
    }
    return 1;
  }
}
