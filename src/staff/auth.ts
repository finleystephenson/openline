// Who may use the staff workspace, and proof that a request really comes from them.
//
//   Staff     a short list of people, kept in the same SQLite file. There is no sign-up route: people are added from
//             the terminal (`pnpm staff add "Name"`), so nobody can make themselves staff, or an admin, from a browser.
//   Sign-in   a password (if one was set with `pnpm staff password "Name"`), or a one-time code printed in the terminal
//             that runs OpenLine. The terminal is the delivery channel because whoever can read it already runs the
//             server, which makes the first run easy and needs no email set-up.
//   Session   a random 32-byte token in an HttpOnly, SameSite=Strict cookie. Only its SHA-256 is stored, so a copy of
//             the database can't be used to sign in. Each session has its own CSRF token, which every action must send.
//
// Library choice: node:crypto only (scrypt, randomBytes, timingSafeEqual). No auth dependency to audit.

import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export type StaffMember = { id: string; name: string };

const SESSION_DAYS = 7;
const CODE_MINUTES = 10;
const CODE_TRIES = 5;
// Crockford's base32 letters: no I, L, O or U, so a code read off a terminal can't be misread.
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 10; // 32^10 ≈ 10^15 possibilities, five tries per code, ten minutes: guessing is pointless

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${scryptSync(password, salt, 64).toString("base64")}`;
}

export function checkPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  return same(scryptSync(password, Buffer.from(salt, "base64"), 64).toString("base64"), hash);
}

export function newCode(): string {
  let s = "";
  for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}
/** "k7q2 m9xr-ab" and "K7Q2M9XRAB" are the same code. */
export const normaliseCode = (raw: string) => raw.toUpperCase().replace(/[^0-9A-Z]/g, "");

export class StaffAuth {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  /** Pending sign-in codes by staff id. In memory: a code only needs to live ten minutes. */
  readonly #codes = new Map<string, { hash: string; expires: number; tries: number }>();

  constructor(path: string, now: () => number = Date.now) {
    // A second connection to the same file (WAL mode allows it). With ":memory:" it is its own database, which is
    // fine: these tables have no links to the others.
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS staff (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, password TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS staff_sessions (
        token_hash TEXT PRIMARY KEY, staff_id TEXT NOT NULL REFERENCES staff(id), csrf TEXT NOT NULL,
        expires_at INTEGER NOT NULL, created_at TEXT NOT NULL);
    `);
    this.#now = now;
  }

  close(): void {
    this.#db.close();
  }

  // ------------------------------------------------------------------ staff

  list(): StaffMember[] {
    return (this.#db.prepare("SELECT id, name FROM staff ORDER BY created_at, name").all() as StaffMember[]).map((r) => ({ id: r.id, name: r.name }));
  }

  get(id: string): StaffMember | null {
    const r = this.#db.prepare("SELECT id, name FROM staff WHERE id = ?").get(id) as StaffMember | undefined;
    return r ? { id: r.id, name: r.name } : null;
  }

  byName(name: string): StaffMember | null {
    const r = this.#db.prepare("SELECT id, name FROM staff WHERE name_key = ?").get(nameKey(name)) as StaffMember | undefined;
    return r ? { id: r.id, name: r.name } : null;
  }

  /** Terminal only (the CLI and first-run set-up). There is deliberately no HTTP route that calls this. */
  add(name: string): StaffMember {
    const clean = name.trim().replace(/\s+/g, " ");
    if (clean.length < 1 || clean.length > 60) throw new Error("A name is 1 to 60 characters.");
    const existing = this.byName(clean);
    if (existing) return existing;
    const slug = nameKey(clean).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "staff";
    const id = `staff:${slug}-${randomBytes(3).toString("hex")}`;
    this.#db.prepare("INSERT INTO staff (id, name, name_key, created_at) VALUES (?,?,?,?)").run(id, clean, nameKey(clean), new Date(this.#now()).toISOString());
    return { id, name: clean };
  }

  setPassword(id: string, password: string): void {
    if (password.length < 12) throw new Error("Use at least 12 characters.");
    this.#db.prepare("UPDATE staff SET password = ? WHERE id = ?").run(hashPassword(password), id);
    this.#db.prepare("DELETE FROM staff_sessions WHERE staff_id = ?").run(id); // a new password signs out old sessions
  }

  // ------------------------------------------------------------------ sign-in

  /** Checks a password. The same work is done for unknown names, so timing doesn't reveal who is on the team. */
  passwordSignIn(name: string, password: string): StaffMember | null {
    const r = this.#db.prepare("SELECT id, name, password FROM staff WHERE name_key = ?").get(nameKey(name)) as { id: string; name: string; password: string | null } | undefined;
    const ok = checkPassword(password, r?.password ?? DUMMY_HASH);
    return ok && r?.password ? { id: r.id, name: r.name } : null;
  }

  /** Makes a one-time code for a staff member, replacing any earlier one. Returns null for names not on the team. */
  issueCode(name: string): { staff: StaffMember; code: string } | null {
    const staff = this.byName(name);
    if (!staff) return null;
    const code = newCode();
    this.#codes.set(staff.id, { hash: sha256(code), expires: this.#now() + CODE_MINUTES * 60_000, tries: 0 });
    return { staff, code };
  }

  /** A code works once, within ten minutes, and dies after five wrong tries. */
  codeSignIn(name: string, raw: string): StaffMember | null {
    const staff = this.byName(name);
    const pending = staff ? this.#codes.get(staff.id) : undefined;
    if (!staff || !pending) return null;
    if (pending.expires < this.#now() || pending.tries >= CODE_TRIES) {
      this.#codes.delete(staff.id);
      return null;
    }
    if (!same(sha256(normaliseCode(raw)), pending.hash)) {
      pending.tries++;
      return null;
    }
    this.#codes.delete(staff.id);
    return staff;
  }

  // ------------------------------------------------------------------ sessions

  startSession(staffId: string): { token: string; csrf: string; maxAge: number } {
    const token = randomBytes(32).toString("base64url");
    const csrf = randomBytes(32).toString("base64url");
    const maxAge = SESSION_DAYS * 86_400;
    this.#db.prepare("INSERT INTO staff_sessions (token_hash, staff_id, csrf, expires_at, created_at) VALUES (?,?,?,?,?)").run(sha256(token), staffId, csrf, this.#now() + maxAge * 1000, new Date(this.#now()).toISOString());
    return { token, csrf, maxAge };
  }

  session(token: string | undefined): { staff: StaffMember; csrf: string } | null {
    if (!token || token.length > 100) return null;
    const r = this.#db.prepare("SELECT s.staff_id, s.csrf, s.expires_at, t.name FROM staff_sessions s JOIN staff t ON t.id = s.staff_id WHERE s.token_hash = ?").get(sha256(token)) as { staff_id: string; csrf: string; expires_at: number; name: string } | undefined;
    if (!r) return null;
    if (r.expires_at < this.#now()) {
      this.endSession(token);
      return null;
    }
    return { staff: { id: r.staff_id, name: r.name }, csrf: r.csrf };
  }

  endSession(token: string): void {
    this.#db.prepare("DELETE FROM staff_sessions WHERE token_hash = ?").run(sha256(token));
  }

  static csrfMatches(expected: string, given: string | undefined): boolean {
    return !!given && same(expected, given);
  }
}

const nameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
// Checked against when the name is unknown or has no password, so a wrong name costs the same time as a wrong password.
const DUMMY_HASH = hashPassword(randomBytes(16).toString("hex"));
