import { describe, expect, it, vi } from 'vitest';

/** Redis pub/sub as the bus uses it: one hub, a message to every subscriber of its channel. */
const hub = vi.hoisted(() => {
  const listeners = new Map<string, Array<(channel: string, raw: string) => void>>();
  const connection = () => {
    let onMessage: ((channel: string, raw: string) => void) | null = null;
    const channels: string[] = [];
    return {
      async subscribe(channel: string) {
        channels.push(channel);
        const list = listeners.get(channel) ?? [];
        list.push((c, raw) => onMessage?.(c, raw));
        listeners.set(channel, list);
      },
      on(_event: 'message', fn: (channel: string, raw: string) => void) {
        onMessage = fn;
      },
      async publish(channel: string, raw: string) {
        (listeners.get(channel) ?? []).forEach((fn) => fn(channel, raw));
        return 1;
      },
      disconnect() {},
    };
  };
  return { connection, channels: () => [...listeners.keys()] };
});
vi.mock('./redis.js', () => ({ redisConnection: () => hub.connection() }));

import { RedisBus } from './redis-bus.js';

describe('Redis cluster bus', () => {
  it("every process of a deployment hears it; a deployment under another prefix on the same Redis never does", async () => {
    const qaA = new RedisBus('redis://test', 'qa:');
    const qaB = new RedisBus('redis://test', 'qa:');
    const prod = new RedisBus('redis://test', 'production:');
    const heard: string[] = [];
    qaA.subscribe('framework:realtime', (p: { to: string }) => void heard.push(`qaA ${p.to}`));
    qaB.subscribe('framework:realtime', (p: { to: string }) => void heard.push(`qaB ${p.to}`));
    prod.subscribe('framework:realtime', (p: { to: string }) => void heard.push(`prod ${p.to}`));
    await new Promise((resolve) => setTimeout(resolve, 0));

    await qaA.publish('framework:realtime', { to: 'company:5' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(heard.sort()).toEqual(['qaA company:5', 'qaB company:5']);
    expect(hub.channels().sort()).toEqual(['production:ops:bus', 'qa:ops:bus']);
    await Promise.all([qaA.close(), qaB.close(), prod.close()]);
  });
});
