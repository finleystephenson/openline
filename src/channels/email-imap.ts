// Reads the business's mailbox over IMAP and hands each new message to channels/email.ts.
//
// Library: imapflow, the maintained, promise-based IMAP client (the old node-imap is abandoned). It does IDLE for us.
// IDLE (the server tells us when mail arrives) is used wherever the server supports it; and a poll every minute runs
// regardless, so a server without IDLE, or a dropped IDLE, only costs a minute. TLS is always on and verified.
//
// Messages are marked read only after they were handled, so a crash means a retry, and the Message-ID de-duplication
// in the store makes a retry harmless. Messages over the size limit are never downloaded.

import { ImapFlow } from "imapflow";
import { MAX_RAW_BYTES } from "./email-parse.ts";

/** `tls` is for tests only (trust a local test certificate); real settings never set it and get full verification. */
export type ImapSettings = { host: string; port: number; user: string; password: string; tls?: { ca?: string; servername?: string } };
export type MailboxHandler = (raw: Buffer) => Promise<unknown>;

const POLL_MS = 60_000;

export function startMailbox(s: ImapSettings, onMessage: MailboxHandler, onTooLarge: () => void = () => {}, log: (m: string) => void = console.error): { stop(): void } {
  let stopped = false;
  let wake: (() => void) | undefined;
  // Set when the server says something changed. Checked before waiting, so news that arrives while we are busy is not missed.
  let dirty = false;
  let client: ImapFlow | undefined;

  async function session() {
    client = new ImapFlow({
      host: s.host, port: s.port, secure: true, auth: { user: s.user, pass: s.password }, logger: false,
      // imapflow waits 15s of quiet before IDLE by default; we have nothing else to run, so start sooner.
      autoIdleDelay: 2000,
      tls: { minVersion: "TLSv1.2", rejectUnauthorized: true, ...s.tls },
    });
    client.on("error", () => {}); // a dropped connection ends the wait below; the loop reconnects
    await client.connect();
    client.on("exists", () => { dirty = true; wake?.(); });
    client.on("close", () => { dirty = true; wake?.(); });
    while (!stopped && client.usable) {
      dirty = false;
      // The lock is held only while working. imapflow starts IDLE by itself only when no lock is held, so waiting with
      // the lock released is what lets the server's "new mail" notice reach us.
      const lock = await client.getMailboxLock("INBOX");
      try {
        for (const uid of (await client.search({ seen: false }, { uid: true })) || []) {
          const meta = await client.fetchOne(String(uid), { size: true }, { uid: true });
          if (meta && meta.size !== undefined && meta.size > MAX_RAW_BYTES) {
            onTooLarge();
          } else {
            const full = await client.fetchOne(String(uid), { source: true }, { uid: true });
            if (full && full.source) await onMessage(full.source);
          }
          await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
        }
      } finally {
        lock.release();
      }
      if (!dirty) await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, POLL_MS);
        wake = () => { clearTimeout(t); resolve(); };
      });
    }
  }

  void (async () => {
    let failures = 0;
    while (!stopped) {
      try {
        await session();
        failures = 0;
      } catch (e) {
        failures++;
        // The error text can include the server's reply; the password is never in it.
        log(`[email] mailbox connection failed (${e instanceof Error ? e.message.slice(0, 120) : "unknown"}); retrying`);
      }
      if (!stopped) await new Promise((r) => setTimeout(r, Math.min(300_000, 5_000 * 2 ** Math.min(failures, 6))));
    }
  })();

  return {
    stop() {
      stopped = true;
      wake?.();
      void client?.logout().catch(() => {});
    },
  };
}
