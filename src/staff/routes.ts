// The staff workspace over HTTP: the page at /staff and the JSON it uses under /staff/api.
//
// Security, in the order a request meets it:
//   1. Every /staff response carries a strict Content-Security-Policy (no inline script, nothing from other sites),
//      so even text that slipped past escaping couldn't run.
//   2. Everything under /staff/api except signing in needs a session cookie (401 otherwise).
//   3. Every request that changes something must be JSON, same-origin (Origin and Sec-Fetch-Site), and carry the
//      session's CSRF token in X-CSRF-Token (403 otherwise).
//   4. Who did it always comes from the session, never from the request body.
//   5. Approving goes through SendGate.approve with the payload hash the person was shown: the same single-use,
//      atomic claim the MCP connector uses. There is no other way to send from here.
//   6. Every approve, edit, reject, takeover, hand-back and sign-in is written to the audit log with the person's name.

import { readFileSync } from "node:fs";
import type { Context, Hono, Next } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { GateError, type Human } from "../core/gate.ts";
import { OpenLineError } from "../core/openline.ts";
import type { Runtime } from "../runtime.ts";
import { clientIp, tooMany } from "../channels/web.ts";
import { StaffAuth, type StaffMember } from "./auth.ts";
import { VIEWS, Workspace, type View } from "./views.ts";

const COOKIE = "ol_staff";
const ID = /^[A-Za-z0-9:_-]{1,64}$/;
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

type Env = { Variables: { staff: StaffMember; csrf: string } };

export type StaffOptions = {
  auth: StaffAuth;
  /** Where sign-in codes go. The terminal by default; tests capture them. */
  deliverCode?: (name: string, code: string) => void;
  /** Read the page files on every request (tests and `pnpm dev`) or once at start-up. */
  publicDir?: string;
};

/** Live updates: anything that changes a conversation pings every open workspace, which then refetches. */
export class Changes {
  #fns = new Set<() => void>();
  on(fn: () => void) {
    this.#fns.add(fn);
    return () => void this.#fns.delete(fn);
  }
  emit() {
    for (const fn of this.#fns) fn();
  }
}

export function staffRoutes(app: Hono, rt: Runtime, o: StaffOptions): { changes: Changes; workspace: Workspace } {
  const { auth } = o;
  const changes = new Changes();
  rt.openline.onEntry(() => changes.emit());
  const names = (id: string) => auth.get(id)?.name ?? (id === "staff:owner" ? rt.settings.business.ownerName : id.replace(/^staff:/, ""));
  const ws = new Workspace({ store: rt.store, policy: () => rt.gate.policy, names, paused: () => rt.state.paused });
  const deliver = o.deliverCode ?? ((name, code) => console.log(`\nSign-in code for ${name}: ${code.slice(0, 5)}-${code.slice(5)}  (works once, for 10 minutes)\n`));
  const dir = o.publicDir ?? "public";
  const file = (name: string) => readFileSync(`${dir}/${name}`, "utf8");

  // ---------------------------------------------------------------- headers, page and assets

  app.use("/staff/*", async (c, next) => {
    await next();
    c.header("Content-Security-Policy", CSP);
    c.header("Referrer-Policy", "no-referrer");
    if (c.req.path.startsWith("/staff/api")) c.header("Cache-Control", "no-store");
  });
  app.use("/staff", async (c, next) => {
    await next();
    c.header("Content-Security-Policy", CSP);
  });
  app.get("/staff", (c) => c.html(file("staff.html")));
  app.get("/staff/app.js", (c) => c.body(file("staff.js"), 200, { "Content-Type": "text/javascript; charset=utf-8" }));
  app.get("/staff/app.css", (c) => c.body(file("staff.css"), 200, { "Content-Type": "text/css; charset=utf-8" }));

  // ---------------------------------------------------------------- guards

  const sameOrigin = (c: Context) => {
    const site = c.req.header("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return false;
    const origin = c.req.header("origin");
    if (origin) {
      try {
        if (new URL(origin).host !== (c.req.header("host") ?? new URL(c.req.url).host)) return false;
      } catch {
        return false;
      }
    }
    // A JSON body can't be sent cross-site without a CORS preflight, which this server never grants.
    return (c.req.header("content-type") ?? "").startsWith("application/json");
  };

  const signedIn = async (c: Context<Env>, next: Next) => {
    const s = auth.session(getCookie(c, COOKIE));
    if (!s) return c.json({ error: "signed_out" }, 401);
    c.set("staff", s.staff);
    c.set("csrf", s.csrf);
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      if (!sameOrigin(c) || !StaffAuth.csrfMatches(s.csrf, c.req.header("x-csrf-token"))) return c.json({ error: "csrf" }, 403);
    }
    await next();
  };

  const secureCookie = (c: Context) => {
    const url = new URL(c.req.url);
    const https = url.protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
    // Browsers disagree about Secure cookies on plain http://localhost, so that one case (your own machine) goes
    // without the flag. Anywhere else the cookie is Secure, which means the workspace only works over https.
    return https || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  };

  const startSession = (c: Context, staff: StaffMember, how: string) => {
    const s = auth.startSession(staff.id);
    setCookie(c, COOKIE, s.token, { httpOnly: true, sameSite: "Strict", secure: secureCookie(c), path: "/", maxAge: s.maxAge });
    rt.store.audit({ kind: "staff_action", actor: staff.id, data: { action: "sign_in", name: staff.name, how } });
    return c.json({ staff, csrf: s.csrf });
  };

  const human = (s: StaffMember): Human => ({ kind: "staff", id: s.id, name: s.name });
  const act = (s: StaffMember, action: string, data: Record<string, unknown>) => rt.store.audit({ kind: "staff_action", actor: s.id, contactId: data.contactId as string | undefined, data: { action, name: s.name, ...data, contactId: undefined } });
  const fail = (c: Context, e: unknown) => {
    if (e instanceof GateError || e instanceof OpenLineError) return c.json({ error: e.code, message: e.message }, e.code === "not_found" ? 404 : 409);
    console.error("[staff] action failed", e);
    return c.json({ error: "failed", message: "That didn't work. Nothing was sent." }, 500);
  };
  const body = async <T extends z.ZodType>(c: Context, schema: T) => schema.safeParse(await c.req.json().catch(() => null));

  // ---------------------------------------------------------------- signing in

  const Name = z.string().trim().min(1).max(60);
  const limited = (c: Context, what: string, name: string) => tooMany(`staff-${what}:${clientIp((n) => c.req.header(n))}`, 20) || tooMany(`staff-${what}:${name.toLowerCase()}`, 10);

  app.post("/staff/api/sign-in/password", async (c) => {
    if (!sameOrigin(c)) return c.json({ error: "csrf" }, 403);
    const b = await body(c, z.object({ name: Name, password: z.string().min(1).max(200) }));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    if (limited(c, "pw", b.data.name)) return c.json({ error: "slow_down", message: "Too many tries. Wait a while." }, 429);
    const s = auth.passwordSignIn(b.data.name, b.data.password);
    return s ? startSession(c, s, "password") : c.json({ error: "wrong", message: "That name and password don't match." }, 401);
  });

  app.post("/staff/api/sign-in/code/new", async (c) => {
    if (!sameOrigin(c)) return c.json({ error: "csrf" }, 403);
    const b = await body(c, z.object({ name: Name }));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    if (limited(c, "code-new", b.data.name)) return c.json({ error: "slow_down", message: "Too many codes. Wait a while." }, 429);
    const issued = auth.issueCode(b.data.name);
    if (issued) deliver(issued.staff.name, issued.code);
    // The same answer either way, so this can't be used to find out who works here.
    return c.json({ ok: true });
  });

  app.post("/staff/api/sign-in/code", async (c) => {
    if (!sameOrigin(c)) return c.json({ error: "csrf" }, 403);
    const b = await body(c, z.object({ name: Name, code: z.string().min(1).max(40) }));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    if (limited(c, "code", b.data.name)) return c.json({ error: "slow_down", message: "Too many tries. Wait a while." }, 429);
    const s = auth.codeSignIn(b.data.name, b.data.code);
    return s ? startSession(c, s, "code") : c.json({ error: "wrong", message: "That code didn't work. Codes last 10 minutes and work once." }, 401);
  });

  // ---------------------------------------------------------------- signed in

  app.use("/staff/api/*", async (c, next) => (c.req.path.startsWith("/staff/api/sign-in/") ? next() : signedIn(c as unknown as Context<Env>, next)));
  const r = app as unknown as Hono<Env>;

  r.post("/staff/api/sign-out", (c) => {
    const token = getCookie(c, COOKIE);
    if (token) auth.endSession(token);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  r.get("/staff/api/me", (c) => c.json({ staff: c.get("staff"), csrf: c.get("csrf"), business: rt.settings.business.name, paused: rt.state.paused }));

  r.get("/staff/api/inbox", async (c) => {
    const view = (c.req.query("view") ?? "approval") as View;
    if (!VIEWS.includes(view)) return c.json({ error: "invalid" }, 400);
    return c.json(await ws.inbox(view));
  });

  r.get("/staff/api/conversations/:id", async (c) => {
    const id = c.req.param("id");
    if (!ID.test(id) || !rt.store.conversationContact(id)) return c.json({ error: "not_found" }, 404);
    return c.json(await ws.conversation(id));
  });

  r.get("/staff/api/leads/:contactId", async (c) => {
    const id = c.req.param("contactId");
    const lead = ID.test(id) ? await ws.lead(id) : null;
    return lead ? c.json(lead) : c.json({ error: "not_found" }, 404);
  });

  r.get("/staff/api/stream", (c) =>
    streamSSE(c, async (sse) => {
      let wake: () => void = () => {};
      let pending = false;
      const off = changes.on(() => {
        pending = true;
        wake();
      });
      sse.onAbort(() => off());
      try {
        while (!sse.aborted) {
          await new Promise<void>((res) => {
            wake = res;
            setTimeout(res, 25_000); // a heartbeat keeps proxies from closing a quiet stream
          });
          await sse.writeSSE(pending ? { event: "change", data: "{}" } : { event: "ping", data: "{}" });
          pending = false;
        }
      } finally {
        off();
      }
    }),
  );

  // ---------------------------------------------------------------- approvals

  const approvalFor = (c: Context) => {
    const id = c.req.param("id") ?? "";
    return ID.test(id) ? rt.store.getApproval(id) : null;
  };

  r.post("/staff/api/approvals/:id/approve", async (c) => {
    const staff = c.get("staff");
    const a = approvalFor(c);
    if (!a) return c.json({ error: "not_found" }, 404);
    const b = await body(c, z.object({ hash: z.string().length(64) }));
    if (!b.success) return c.json({ error: "invalid", message: "Reload and try again." }, 400);
    try {
      const out = await rt.gate.approve(a.id, human(staff), b.data.hash);
      act(staff, "approve", { approvalId: a.id, outcome: out.status, contactId: a.contactId });
      if (out.status === "sent" && a.conversationId) {
        // So the AI knows what went out when it next reads this conversation.
        await rt.store.append(a.conversationId, { type: "event", kind: "approval_sent", summary: `Sent by ${a.channel} after ${staff.name} approved it: ${a.body}` });
      }
      changes.emit();
      return c.json(out.status === "blocked" ? { status: "blocked", reasons: out.decision.reasons } : { status: out.status });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post("/staff/api/approvals/:id/reject", async (c) => {
    const staff = c.get("staff");
    const a = approvalFor(c);
    if (!a) return c.json({ error: "not_found" }, 404);
    const b = await body(c, z.object({ reason: z.string().trim().min(3).max(500) }));
    if (!b.success) return c.json({ error: "reason_needed", message: "Say why in a few words. It's how the AI learns." }, 400);
    try {
      rt.gate.reject(a.id, human(staff), b.data.reason);
      act(staff, "reject", { approvalId: a.id, reason: b.data.reason, contactId: a.contactId });
      changes.emit();
      return c.json({ status: "rejected" });
    } catch (e) {
      return fail(c, e);
    }
  });

  // An edit is two existing steps: the AI's draft is rejected (with the new text as the reason, so the AI learns from
  // the change), and the edited text is proposed as the staff member's own message, which the gate treats as approved
  // by them. The gate is asked first, so a blocked edit changes nothing.
  r.post("/staff/api/approvals/:id/edit", async (c) => {
    const staff = c.get("staff");
    const a = approvalFor(c);
    if (!a) return c.json({ error: "not_found" }, 404);
    const b = await body(c, z.object({ body: z.string().trim().min(1).max(5000), hash: z.string().length(64) }));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    if (a.status !== "pending") return c.json({ error: "not_pending", message: "Someone already decided this one." }, 409);
    if (b.data.hash !== a.hash) return c.json({ error: "hash_mismatch", message: "The draft changed since you opened it. Reload." }, 409);
    const req = { channel: a.channel, contactId: a.contactId, conversationId: a.conversationId, kind: a.kind, subject: a.subject, body: b.data.body, author: human(staff) };
    try {
      const check = await rt.gate.check(req);
      if (check.outcome === "block") return c.json({ status: "blocked", reasons: check.reasons });
      rt.gate.reject(a.id, human(staff), `Edited before sending. Sent instead: ${b.data.body}`.slice(0, 500));
      const out = await rt.gate.propose(req);
      act(staff, "edit", { approvalId: a.id, outcome: out.status, contactId: a.contactId });
      if (out.status !== "blocked" && a.conversationId) await rt.openline.staffSays(a.conversationId, staff, out.approval.body);
      changes.emit();
      return c.json(out.status === "blocked" ? { status: "blocked", reasons: out.decision.reasons } : { status: out.status });
    } catch (e) {
      return fail(c, e);
    }
  });

  // ---------------------------------------------------------------- conversations

  const convFor = async (c: Context) => {
    const id = c.req.param("id") ?? "";
    return ID.test(id) && rt.store.conversationContact(id) ? rt.store.getConversation(id) : null;
  };

  r.post("/staff/api/conversations/:id/take-over", async (c) => {
    const staff = c.get("staff");
    const conv = await convFor(c);
    if (!conv) return c.json({ error: "not_found" }, 404);
    if (conv.lead === "staff" && conv.leadStaff?.id === staff.id) return c.json({ lead: "staff" });
    await rt.openline.takeOver(conv.id, staff, "took over from the workspace");
    rt.store.audit({ kind: "takeover", actor: staff.id, contactId: conv.customerId, data: { conversationId: conv.id, name: staff.name, from: conv.leadStaff?.name ?? "ai" } });
    changes.emit();
    return c.json({ lead: "staff" });
  });

  r.post("/staff/api/conversations/:id/hand-back", async (c) => {
    const staff = c.get("staff");
    const conv = await convFor(c);
    if (!conv) return c.json({ error: "not_found" }, 404);
    const b = await body(c, z.object({ note: z.string().trim().max(1000).optional() }));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    // Like the MCP hand-back: the note waits on the timeline and the AI reads it on the customer's next message, so
    // handing back never makes the AI write to someone unprompted.
    await rt.openline.handBack(conv.id, staff);
    if (b.data.note) await rt.store.append(conv.id, { type: "note", by: { kind: "staff", id: staff.id, name: staff.name }, text: b.data.note });
    rt.store.audit({ kind: "hand_back", actor: staff.id, contactId: conv.customerId, data: { conversationId: conv.id, name: staff.name } });
    changes.emit();
    return c.json({ lead: "ai" });
  });

  r.post("/staff/api/conversations/:id/reply", async (c) => {
    const staff = c.get("staff");
    const conv = await convFor(c);
    if (!conv) return c.json({ error: "not_found" }, 404);
    if (conv.lead !== "staff" || conv.leadStaff?.id !== staff.id) return c.json({ error: "not_yours", message: "Take over first." }, 409);
    const b = await body(c, z.object({ text: z.string().trim().min(1).max(2000) }));
    if (!b.success) return c.json({ error: "invalid" }, 400);
    const contact = await rt.store.getCustomer(conv.customerId);
    const via = (await ws.conversation(conv.id)).replyVia;
    if (!via) return c.json({ error: "no_route", message: "They have no number or email, so a reply can't reach them." }, 409);
    if (via.channel === "web") {
      // A reply inside a chat the visitor started and still has open: nothing is pushed to a phone or inbox, so it
      // isn't a send for the gate (docs/adr/0001-send-gate.md, "What the gate does not cover"). Their page polls for it.
      await rt.openline.staffSays(conv.id, staff, b.data.text);
      act(staff, "reply", { conversationId: conv.id, outcome: "chat", contactId: contact.id });
      changes.emit();
      return c.json({ status: "chat" });
    }
    try {
      // A person wrote it, so it counts as approved by them. Opt-outs, consent and caps are still checked.
      const out = await rt.gate.propose({ channel: via.channel, contactId: contact.id, conversationId: conv.id, kind: "service", body: b.data.text, author: human(staff) });
      if (out.status === "blocked") return c.json({ status: "blocked", reasons: out.decision.reasons });
      await rt.openline.staffSays(conv.id, staff, b.data.text);
      act(staff, "reply", { conversationId: conv.id, outcome: out.status, contactId: contact.id });
      changes.emit();
      return c.json({ status: out.status });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post("/staff/api/conversations/:id/done", async (c) => {
    const staff = c.get("staff");
    const conv = await convFor(c);
    if (!conv) return c.json({ error: "not_found" }, 404);
    await rt.store.updateConversation(conv.id, { status: conv.status === "closed" ? "open" : "closed" });
    act(staff, conv.status === "closed" ? "reopen" : "done", { conversationId: conv.id, contactId: conv.customerId });
    changes.emit();
    return c.json({ status: conv.status === "closed" ? "open" : "closed" });
  });

  // Actions the AI asked for that need a person (a refund over the limit, an exception). The core checks the action
  // belongs to this conversation and is still waiting.
  r.post("/staff/api/conversations/:id/actions/:actionId", async (c) => {
    const staff = c.get("staff");
    const conv = await convFor(c);
    const actionId = c.req.param("actionId");
    if (!conv || !ID.test(actionId)) return c.json({ error: "not_found" }, 404);
    const b = await body(c, z.object({ approved: z.boolean(), reason: z.string().trim().max(500).optional() }));
    if (!b.success || (!b.data.approved && (b.data.reason ?? "").length < 3)) return c.json({ error: "reason_needed", message: "Say why in a few words." }, 400);
    try {
      await rt.openline.decide(conv.id, actionId, b.data.approved, { kind: "staff", id: staff.id, name: staff.name }, b.data.reason).catch((e) => {
        // The decision is recorded before the AI is asked to reply; without a model the reply just doesn't happen.
        if (!rt.hasModel && !(e instanceof OpenLineError)) return;
        throw e;
      });
      act(staff, b.data.approved ? "approve_action" : "decline_action", { conversationId: conv.id, actionId, reason: b.data.reason, contactId: conv.customerId });
      changes.emit();
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  return { changes, workspace: ws };
}
