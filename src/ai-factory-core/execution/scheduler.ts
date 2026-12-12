export interface Slot { release(): void }

export interface Claim {
  slot?: Slot;
  ready: Promise<Slot>;
  cancel(reason: string): void;
}

interface Waiter {
  limit: number;
  grant(slot: Slot): void;
  refuse(error: Error): void;
  timer?: NodeJS.Timeout;
}

const noSlot: Slot = { release: () => undefined };

export class Scheduler {
  private active = new Map<string, number>();
  private waiting = new Map<string, Waiter[]>();

  request(key: string, limit?: number, waitMs?: number): Claim {
    if (!limit || limit < 1) return { slot: noSlot, ready: Promise.resolve(noSlot), cancel: () => undefined };
    if ((this.active.get(key) ?? 0) < limit && !this.queued(key)) {
      const slot = this.take(key);
      return { slot, ready: Promise.resolve(slot), cancel: () => undefined };
    }
    return this.enqueue(key, limit, waitMs);
  }

  queued(key: string): number {
    return this.waiting.get(key)?.length ?? 0;
  }

  private take(key: string): Slot {
    this.active.set(key, (this.active.get(key) ?? 0) + 1);
    let held = true;
    return {
      release: () => {
        if (!held) return;
        held = false;
        this.active.set(key, (this.active.get(key) ?? 1) - 1);
        this.drain(key);
      },
    };
  }

  private enqueue(key: string, limit: number, waitMs?: number): Claim {
    let waiter!: Waiter;
    const ready = new Promise<Slot>((grant, refuse) => { waiter = { limit, grant, refuse: (e) => refuse(e) }; });
    const queue = this.waiting.get(key) ?? [];
    queue.push(waiter);
    this.waiting.set(key, queue);
    const leave = () => {
      if (waiter.timer) clearTimeout(waiter.timer);
      const q = this.waiting.get(key) ?? [];
      const at = q.indexOf(waiter);
      if (at < 0) return false;
      q.splice(at, 1);
      return true;
    };
    if (waitMs !== undefined) waiter.timer = setTimeout(() => { if (leave()) waiter.refuse(new Error(`waited ${waitMs} ms in the queue for a free place on '${key}' and none came`)); }, waitMs);
    ready.catch(() => undefined);
    return { ready, cancel: (reason) => { if (leave()) waiter.refuse(new Error(reason)); } };
  }

  private drain(key: string): void {
    const queue = this.waiting.get(key) ?? [];
    while (queue.length && (this.active.get(key) ?? 0) < queue[0].limit) {
      const next = queue.shift()!;
      if (next.timer) clearTimeout(next.timer);
      next.grant(this.take(key));
    }
  }
}

export const scheduler = new Scheduler();
