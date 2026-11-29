// Durable key-value storage for Eignavakt (subscribers, matches, deliveries and
// the listing snapshot). One small Redis-like interface with three backends:
// - Upstash Redis over its REST API (production; no SDK dependency),
// - a JSON file under .eignavakt-dev/ or EIGNAVAKT_DEV_DIR (local development only),
// - memory (unit tests).
// Values are JSON. Keys are namespaced by the callers ("ev:", "listings:").
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type SetOptions = { ttl?: number; nx?: boolean };
export interface Store {
  kind: "upstash" | "file" | "memory";
  get<T>(key: string): Promise<T | null>;
  mget<T>(keys: string[]): Promise<(T | null)[]>;
  // Returns false when `nx` is set and the key already existed.
  set(key: string, value: unknown, options?: SetOptions): Promise<boolean>;
  del(key: string): Promise<void>;
  // Increments a counter; the expiry is set when the counter is created.
  incr(key: string, ttl: number): Promise<number>;
  sadd(key: string, member: string): Promise<void>;
  srem(key: string, member: string): Promise<void>;
  smembers(key: string): Promise<string[]>;
}

// ---------------------------------------------------------------------------
type Entry = { v: unknown; exp: number | null };
class LocalStore implements Store {
  kind: "file" | "memory";
  private data = new Map<string, Entry>();
  private loaded: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private file: string | null,
    private clock: () => number = Date.now,
  ) {
    this.kind = file ? "file" : "memory";
  }
  private async load() {
    if (!this.file) return;
    // Re-read on every operation: several Next.js workers may share the file.
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8"));
      this.data = new Map(Object.entries(raw));
    } catch {
      this.data = new Map();
    }
  }
  private async save() {
    if (!this.file) return;
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(Object.fromEntries(this.data)));
    await rename(tmp, this.file);
  }
  // Serializes operations within this process; each reads fresh file state.
  private run<T>(fn: () => T | Promise<T>, write: boolean): Promise<T> {
    const next = this.queue.then(async () => {
      await this.load();
      const out = await fn();
      if (write) await this.save();
      return out;
    });
    this.queue = next.catch(() => {});
    return next;
  }
  private live(key: string) {
    const e = this.data.get(key);
    if (!e) return null;
    if (e.exp !== null && e.exp <= this.clock()) {
      this.data.delete(key);
      return null;
    }
    return e;
  }
  get<T>(key: string) {
    return this.run(() => (this.live(key)?.v ?? null) as T | null, false);
  }
  mget<T>(keys: string[]) {
    return this.run(
      () => keys.map((k) => (this.live(k)?.v ?? null) as T | null),
      false,
    );
  }
  set(key: string, value: unknown, options: SetOptions = {}) {
    return this.run(() => {
      if (options.nx && this.live(key)) return false;
      this.data.set(key, {
        v: structuredClone(value),
        exp: options.ttl ? this.clock() + options.ttl * 1000 : null,
      });
      return true;
    }, true);
  }
  del(key: string) {
    return this.run(() => {
      this.data.delete(key);
    }, true);
  }
  incr(key: string, ttl: number) {
    return this.run(() => {
      const e = this.live(key),
        n = (Number(e?.v) || 0) + 1;
      this.data.set(key, { v: n, exp: e?.exp ?? this.clock() + ttl * 1000 });
      return n;
    }, true);
  }
  private setOf(key: string) {
    const v = this.live(key)?.v;
    return new Set(Array.isArray(v) ? (v as string[]) : []);
  }
  sadd(key: string, member: string) {
    return this.run(() => {
      const s = this.setOf(key).add(member);
      this.data.set(key, { v: [...s], exp: null });
    }, true);
  }
  srem(key: string, member: string) {
    return this.run(() => {
      const s = this.setOf(key);
      s.delete(member);
      this.data.set(key, { v: [...s], exp: null });
    }, true);
  }
  smembers(key: string) {
    return this.run(() => [...this.setOf(key)], false);
  }
}

export const memoryStore = (clock?: () => number): Store =>
  new LocalStore(null, clock);
export const fileStore = (file: string): Store => new LocalStore(file);

// ---------------------------------------------------------------------------
// Upstash Redis REST API: POST a command array, receive { result } or { error }.
export function upstashStore(url: string, token: string): Store {
  async function call(command: (string | number)[]) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json().catch(() => ({}))) as {
      result?: unknown;
      error?: string;
    };
    if (!response.ok || body.error)
      throw Error(`Gagnageymsla: ${body.error ?? `HTTP ${response.status}`}`);
    return body.result;
  }
  const parse = <T>(v: unknown) =>
    typeof v === "string" ? (JSON.parse(v) as T) : null;
  return {
    kind: "upstash",
    get: async (key) => parse(await call(["GET", key])),
    mget: async <T>(keys: string[]) =>
      keys.length
        ? ((await call(["MGET", ...keys])) as unknown[]).map((v) => parse<T>(v))
        : [],
    set: async (key, value, options = {}) => {
      const command: (string | number)[] = ["SET", key, JSON.stringify(value)];
      if (options.ttl) command.push("EX", options.ttl);
      if (options.nx) command.push("NX");
      return (await call(command)) === "OK";
    },
    del: async (key) => {
      await call(["DEL", key]);
    },
    incr: async (key, ttl) => {
      const n = Number(await call(["INCR", key]));
      if (n === 1) await call(["EXPIRE", key, ttl]);
      return n;
    },
    sadd: async (key, member) => {
      await call(["SADD", key, member]);
    },
    srem: async (key, member) => {
      await call(["SREM", key, member]);
    },
    smembers: async (key) => (await call(["SMEMBERS", key])) as string[],
  };
}
