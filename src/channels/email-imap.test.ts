// The IMAP loop against a real IMAP server running in this process (imapkit, a strict in-memory test server from the
// authors of imapflow), over real TLS on a local port. No network beyond 127.0.0.1.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { startMailbox } from "./email-imap.ts";

const require = createRequire(import.meta.url);
const imapkit = require("imapkit") as (o: object) => {
  start(port: number, host?: string): Promise<number>; stop(): Promise<void>;
  tlsServer: { address(): AddressInfo | string | null };
  control: { addMessage(path: string, m: { raw: string; flags?: string[] }): { uid: number }; getMessage(path: string, uid: number): { flags: string[] } };
};
const ca = readFileSync(join(dirname(require.resolve("imapkit")), "..", "..", "cert", "server.crt"), "utf8");

const raw = (id: string, body = "Hello") => `From: pat@example.test\r\nTo: hello@garage.test\r\nSubject: ${id}\r\nMessage-ID: <${id}@example.test>\r\n\r\n${body}\r\n`;
const until = async (f: () => boolean, ms = 8000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 25)); } };

async function serve(plugins = ["IDLE"]) {
  const server = imapkit({ plugins, tls: { port: 0, host: "127.0.0.1" } });
  await server.start(0, "127.0.0.1");
  const port = (server.tlsServer.address() as AddressInfo).port;
  return { server, settings: { host: "127.0.0.1", port, user: "testuser", password: "testpass", tls: { ca, servername: "localhost" } } };
}

test("unread mail is delivered on connect, new mail arrives through IDLE, and handled mail is marked read", async () => {
  const { server, settings } = await serve();
  const got: string[] = [];
  const first = server.control.addMessage("INBOX", { raw: raw("old") });
  const box = startMailbox(settings, async (b) => { got.push(b.toString().match(/Message-ID: <([^@]+)@/)![1]); }, () => {}, () => {});
  try {
    await until(() => got.includes("old"));
    const started = Date.now();
    const second = server.control.addMessage("INBOX", { raw: raw("new") });
    await until(() => got.includes("new"));
    assert.ok(Date.now() - started < 5000, "arrived by IDLE, long before the 60 second poll");
    await until(() => server.control.getMessage("INBOX", second.uid).flags.includes("\\Seen") && server.control.getMessage("INBOX", first.uid).flags.includes("\\Seen"));
    assert.deepEqual(got, ["old", "new"], "each message exactly once");
  } finally {
    box.stop();
    await server.stop();
  }
});

test("a message over the size limit is never downloaded, and a wrong password never reaches the handler", async () => {
  const { server, settings } = await serve();
  let big = 0;
  const handled: string[] = [];
  server.control.addMessage("INBOX", { raw: raw("huge", "x".repeat(1_100_000)) });
  const box = startMailbox(settings, async (b) => { handled.push(String(b.length)); }, () => { big++; }, () => {});
  const bad = startMailbox({ ...settings, password: "wrong" }, async () => { handled.push("bad"); }, () => {}, () => {});
  try {
    await until(() => big === 1);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(handled, []);
  } finally {
    box.stop();
    bad.stop();
    await server.stop();
  }
});

test("a certificate we don't trust is refused (TLS is verified)", async () => {
  const { server, settings } = await serve();
  const errors: string[] = [];
  const handled: string[] = [];
  server.control.addMessage("INBOX", { raw: raw("x") });
  const box = startMailbox({ ...settings, tls: { servername: "localhost" } }, async () => { handled.push("x"); }, () => {}, (m) => errors.push(m));
  try {
    await until(() => errors.length > 0);
    assert.deepEqual(handled, []);
  } finally {
    box.stop();
    await server.stop();
  }
});
