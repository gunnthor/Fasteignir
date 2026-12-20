// Polite HTTP client for source adapters: one request at a time per host with
// a configurable minimum interval, conditional requests (ETag/Last-Modified),
// retries with exponential backoff on network errors, 429 and 5xx, and a
// generic User-Agent that identifies the project without personal details.
export const USER_AGENT =
  "FasteignResearchBot/1.0 (+https://fasteign.gunnthor.is/um-gognin; private non-commercial research)";

const lastRequest = new Map<string, number>();
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });

export type FetchOptions = {
  minIntervalMs?: number;
  retries?: number;
  timeoutMs?: number;
  etag?: string | null;
  lastModified?: string | null;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  method?: string;
  body?: string;
  // Test hook.
  fetchImpl?: typeof fetch;
};

export type FetchResponse = {
  status: number;
  notModified: boolean;
  body: Buffer;
  etag: string | null;
  lastModified: string | null;
  url: string;
};

export async function politeFetch(
  url: string,
  o: FetchOptions = {},
): Promise<FetchResponse> {
  const host = new URL(url).host;
  const retries = o.retries ?? 3;
  const doFetch = o.fetchImpl ?? fetch;
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const wait =
      (lastRequest.get(host) ?? 0) + (o.minIntervalMs ?? 1000) - Date.now();
    if (wait > 0) await sleep(wait, o.signal);
    if (attempt > 0)
      await sleep(
        Math.min(60_000, 1000 * 2 ** attempt + Math.floor(Math.random() * 500)),
        o.signal,
      );
    lastRequest.set(host, Date.now());
    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT,
      ...o.headers,
    };
    if (o.etag) headers["If-None-Match"] = o.etag;
    if (o.lastModified) headers["If-Modified-Since"] = o.lastModified;
    try {
      const signals = [AbortSignal.timeout(o.timeoutMs ?? 120_000)];
      if (o.signal) signals.push(o.signal);
      const res = await doFetch(url, {
        headers,
        method: o.method,
        body: o.body,
        signal: AbortSignal.any(signals),
      });
      if (res.status === 304)
        return {
          status: 304,
          notModified: true,
          body: Buffer.alloc(0),
          etag: o.etag ?? null,
          lastModified: o.lastModified ?? null,
          url,
        };
      if (res.status === 429 || res.status >= 500) {
        lastError = Error(`HTTP ${res.status} from ${host}`);
        const retryAfter = Number(res.headers.get("retry-after"));
        if (Number.isFinite(retryAfter) && retryAfter > 0)
          await sleep(Math.min(retryAfter, 300) * 1000, o.signal);
        continue;
      }
      if (!res.ok)
        throw Object.assign(Error(`HTTP ${res.status} from ${host}`), {
          permanent: true,
        });
      return {
        status: res.status,
        notModified: false,
        body: Buffer.from(await res.arrayBuffer()),
        etag: res.headers.get("etag"),
        lastModified: res.headers.get("last-modified"),
        url,
      };
    } catch (e) {
      if (o.signal?.aborted) throw e;
      if ((e as { permanent?: boolean }).permanent) throw e;
      lastError = e as Error;
    }
  }
  throw lastError ?? Error(`Request to ${host} failed`);
}
