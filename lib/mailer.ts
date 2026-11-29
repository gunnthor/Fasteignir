// Email delivery for Eignavakt. Resend (REST, no SDK) in production; a local
// outbox file in development; memory in tests. Every message carries an
// idempotency key: Resend refuses to send the same key twice within 24 hours,
// and the local backends mirror that, so a retried run cannot duplicate mail.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type Mail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
  idempotencyKey: string;
};
export type SendResult =
  | { ok: true; id: string; duplicate?: boolean }
  | { ok: false; error: string; retryable: boolean };
export interface Mailer {
  kind: "resend" | "outbox" | "memory";
  send(mail: Mail): Promise<SendResult>;
}

export function resendMailer(apiKey: string, from: string): Mailer {
  return {
    kind: "resend",
    async send(mail) {
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": mail.idempotencyKey,
          },
          body: JSON.stringify({
            from,
            to: [mail.to],
            subject: mail.subject,
            text: mail.text,
            html: mail.html,
            headers: mail.headers,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const body = (await response.json().catch(() => ({}))) as {
          id?: string;
          message?: string;
        };
        if (response.ok && body.id) return { ok: true, id: body.id };
        return {
          ok: false,
          error: `Resend ${response.status}: ${body.message ?? "óþekkt villa"}`,
          // 4xx other than rate limiting will not succeed on retry.
          retryable: response.status === 429 || response.status >= 500,
        };
      } catch (e) {
        return { ok: false, error: (e as Error).message, retryable: true };
      }
    },
  };
}

export type OutboxEntry = Mail & { id: string; at: string };

// Shared by the memory and file outboxes.
function outboxSend(list: OutboxEntry[], mail: Mail): SendResult {
  const day = Date.now() - 86_400_000,
    existing = list.find(
      (m) => m.idempotencyKey === mail.idempotencyKey && Date.parse(m.at) > day,
    );
  if (existing) return { ok: true, id: existing.id, duplicate: true };
  const id = `out_${list.length + 1}_${mail.idempotencyKey.slice(0, 8)}`;
  list.push({ ...mail, id, at: new Date().toISOString() });
  return { ok: true, id };
}

export function memoryMailer(): Mailer & {
  outbox: OutboxEntry[];
  failNext: number;
} {
  const m = {
    kind: "memory" as const,
    outbox: [] as OutboxEntry[],
    failNext: 0,
    async send(mail: Mail): Promise<SendResult> {
      if (m.failNext > 0) {
        m.failNext--;
        return { ok: false, error: "prófunarbilun", retryable: true };
      }
      return outboxSend(m.outbox, mail);
    },
  };
  return m;
}

export function fileMailer(file: string): Mailer {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    kind: "outbox",
    send(mail) {
      const next = queue.then(async () => {
        let list: OutboxEntry[] = [];
        try {
          list = JSON.parse(await readFile(file, "utf8"));
        } catch {}
        const result = outboxSend(list, mail);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(`${file}.tmp`, JSON.stringify(list, null, 1));
        await rename(`${file}.tmp`, file);
        return result;
      });
      queue = next.catch(() => {});
      return next;
    },
  };
}

export const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
