// Rules about the code itself, checked on every run. They exist because a rule in a comment gets forgotten.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname);
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(root).filter((f) => /\.(ts|json|md)$/.test(f));
const rel = (f: string) => relative(root, f);
const read = (f: string) => readFileSync(f, "utf8");

test("only runtime.ts hands a sending function to the gate; nothing else can send", () => {
  const importers = files.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && /\b(smsTransport|callTransport)\b/.test(read(f))).map(rel).sort();
  assert.deepEqual(importers, ["channels/twilio-api.ts", "runtime.ts"]);
  const wa = files.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && /whatsappTransport/.test(read(f))).map(rel).sort();
  assert.deepEqual(wa, ["channels/whatsapp.ts", "runtime.ts"]);
});

test("only email-smtp.ts sends mail: nodemailer and emailTransport stay out of everything else", () => {
  const prod = files.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  assert.deepEqual(prod.filter((f) => /from "nodemailer"/.test(read(f))).map(rel).sort(), ["channels/email-smtp.ts"]);
  assert.deepEqual(prod.filter((f) => /\bemailTransport\b/.test(read(f))).map(rel).sort(), ["channels/email-smtp.ts", "runtime.ts"]);
  assert.deepEqual(prod.filter((f) => /from "imapflow"/.test(read(f))).map(rel).sort(), ["channels/email-imap.ts"]);
});

test("only twilio-api.ts talks to Twilio's sending API directly", () => {
  const callers = files.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && /api\.twilio\.com/.test(read(f))).map(rel).sort();
  assert.deepEqual(callers, ["channels/twilio-api.ts"]);
});

test("the old prototype is gone and nothing imports it", () => {
  for (const f of files.filter((f) => f.endsWith(".ts"))) assert.doesNotMatch(read(f), /from "\.\.?\/(brain\/|store\.ts|config\.ts|twilio\.ts|guard\.ts)/, rel(f));
});

test("no real person's details are written into the source", () => {
  // Built from pieces so this file doesn't trip its own check.
  const banned = [["Fin", "ley"], ["07", "400"], ["calendar", ".app.google"], ["Exp", "anza"], ["stephen", "son"]].map((p) => new RegExp(p.join(""), "i"));
  for (const f of files) {
    const text = read(f);
    for (const re of banned) assert.doesNotMatch(text, re, `${rel(f)} contains ${re}`);
  }
});

test("no API key, token or private key looks to be committed in source", () => {
  for (const f of files) assert.doesNotMatch(read(f), /sk-ant-[A-Za-z0-9_-]{20,}|AC[0-9a-f]{32}|-----BEGIN [A-Z ]*PRIVATE KEY-----/, rel(f));
});

test("the eval cases, demo page and .env.example name no real person or business", () => {
  const banned = [["Fin", "ley"], ["07", "400"], ["calendar", ".app.google"], ["Exp", "anza"], ["trycloud", "flare"]].map((p) => new RegExp(p.join(""), "i"));
  for (const f of ["../evals/cases.json", "../public/index.html", "../.env.example"]) {
    const text = read(join(root, f));
    for (const re of banned) assert.doesNotMatch(text, re, `${f} contains ${re}`);
  }
});
