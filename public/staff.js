// The staff workspace in the browser. No framework and no build step: a few hundred lines that fetch JSON from
// /staff/api and draw it.
//
// Safety rule for this file: every piece of text is put on the page with textContent (through h() below), never as
// HTML. A test fails the build if innerHTML, outerHTML, insertAdjacentHTML or document.write ever appear here.
"use strict";

// ------------------------------------------------------------------ tiny DOM helpers

/** h("div", { class: "x", onclick: fn }, "text", child) — strings become text nodes, so they can't become markup. */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

const ICONS = {
  email: ["M4 6h16v12H4z", "m4 7 8 6 8-6"],
  sms: ["M4 5h16v11H10l-5 4v-4H4z"],
  call: ["M6 4h3l2 5-2.2 1.4a11 11 0 0 0 4.8 4.8L15 13l5 2v3a2 2 0 0 1-2 2A15 15 0 0 1 4 6a2 2 0 0 1 2-2z"],
  whatsapp: ["M12 3.5a8.5 8.5 0 0 0-7.4 12.7L3.5 20.5l4.4-1.1A8.5 8.5 0 1 0 12 3.5z", "M9 9.5c0 3 2.5 5.5 5.5 5.5"],
  chat: ["M3.5 5h17v12h-17z", "M3.5 8.5h17", "M6 6.8h.01", "M8 6.8h.01"],
  agent: ["M6 8h12v10H6z", "M12 4v4", "M10 4h4", "M9.5 12.5h.01", "M14.5 12.5h.01", "M10 15.5h4"],
  approval: ["M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6z", "m9 12 2.2 2.2L15.5 10"],
  waiting: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 1 0 0-17z", "M12 7.5V12l3 2"],
  person: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4.5 20.5a7.5 7.5 0 0 1 15 0"],
  ai: ["M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z", "M18.5 16v4", "M16.5 18h4"],
  done: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 1 0 0-17z", "m8.5 12.2 2.4 2.4 4.6-5"],
  leads: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 1 0 0-17z", "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 11.5v1"],
  back: ["M15 5l-7 7 7 7"],
  check: ["m5 12.5 4.5 4.5L19 7.5"],
  pen: ["M4 20h4L19 9l-4-4L4 16z"],
  x: ["M6 6l12 12", "M18 6 6 18"],
  hand: ["M5 12h11", "m12 8 4 4-4 4", "M20 5v14"],
  copy: ["M9 9h11v11H9z", "M5 15V4h11"],
  clock: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 1 0 0-17z", "M12 7.5V12l3 2"],
};
function icon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("class", "i");
  s.setAttribute("aria-hidden", "true");
  for (const d of ICONS[name] || []) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    s.append(p);
  }
  return s;
}

const VIEWS = [
  ["approval", "Needs approval"], ["waiting", "Waiting on us"], ["person", "Handed to a person"],
  ["ai", "AI handling"], ["done", "Done"], ["leads", "Leads"],
];
const CHANNEL = { email: "Email", sms: "Text", call: "Call", whatsapp: "WhatsApp", chat: "Website chat", agent: "AI assistant" };
const SEND_WORD = { email: "email", sms: "text", call: "call", whatsapp: "WhatsApp message", web: "chat message" };

const initials = (name) => (name || "?").split(/\s+/).filter((w) => /\p{L}/u.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
const hue = (s) => [...(s || "")].reduce((a, c) => (a * 31 + c.codePointAt(0)) % 360, 7);
const avatar = (name, cls = "av") => h("span", { class: cls, style: { "--h": String(hue(name)) }, "aria-hidden": "true" }, initials(name));
const mark = () => h("span", { class: "mark" }, h("span", { class: "dots" }, h("i")), "OpenLine");

// Times the way a mail client shows them: 14:05 today, Yesterday, Mon, 3 Nov.
function when(iso, long) {
  const d = new Date(iso), now = new Date();
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days === 0) return long ? `Today ${time}` : time;
  if (days === 1) return long ? `Yesterday ${time}` : "Yesterday";
  if (days < 7) return d.toLocaleDateString("en-GB", { weekday: "short" }) + (long ? ` ${time}` : "");
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + (long ? ` ${time}` : "");
}
const dayLabel = (iso) => {
  const days = Math.floor((new Date(new Date().toDateString()) - new Date(new Date(iso).toDateString())) / 86400000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
};
/** +447700900184 → 07700 900184, the way people in the UK write a mobile. */
const phone = (p) => (/^\+447\d{9}$/.test(p || "") ? "0" + p.slice(3, 7) + " " + p.slice(7) : p);
const niceDate = (ymd) => new Date(ymd + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

// ------------------------------------------------------------------ state and API

const S = { me: null, csrf: "", business: "", paused: false, view: "approval", counts: {}, rows: [], sel: null, detail: null, mode: null, open: false, busy: false };
const app = document.getElementById("app");

async function api(path, body) {
  const res = await fetch("/staff/api" + path, body === undefined ? { credentials: "same-origin" } : {
    method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": S.csrf },
    body: JSON.stringify(body),
  });
  if (res.status === 401 && !path.startsWith("/sign-in")) { S.me = null; signIn(); throw new Error("signed out"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || "That didn't work."), { data });
  return data;
}

let toastTimer;
function toast(text) {
  document.querySelector(".toast")?.remove();
  const t = h("div", { class: "toast", role: "status" }, text);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 4200);
}

// ------------------------------------------------------------------ sign in

function signIn(step = "name", name = "", error = "") {
  const err = error ? h("p", { class: "err", role: "alert" }, error) : null;
  let form;
  if (step === "name") {
    form = h("form", { onsubmit: async (e) => {
      e.preventDefault();
      const n = form.elements.name.value.trim();
      if (!n) return;
      try { await api("/sign-in/code/new", { name: n }); signIn("code", n); } catch (x) { signIn("name", n, x.message); }
    } },
      mark(), h("h1", {}, "Sign in"), S.business ? h("div", { class: "biz" }, S.business) : null,
      h("label", {}, "Your name", h("input", { name: "name", autocomplete: "username", value: name, required: true, autofocus: true })),
      err,
      h("button", { class: "btn primary" }, "Get a sign-in code"),
      h("div", { class: "alt" }, h("button", { type: "button", class: "ghost", onclick: () => signIn("password", form.elements.name.value.trim()) }, "Use a password")));
  } else {
    const code = step === "code";
    form = h("form", { onsubmit: async (e) => {
      e.preventDefault();
      const secret = form.elements.secret.value;
      try {
        const r = await api(code ? "/sign-in/code" : "/sign-in/password", code ? { name, code: secret } : { name: form.elements.name.value.trim(), password: secret });
        S.me = r.staff; S.csrf = r.csrf;
        boot();
      } catch (x) { signIn(step, code ? name : form.elements.name.value.trim(), x.message); }
    } },
      mark(), h("h1", {}, code ? "Check the terminal" : "Sign in"),
      code ? h("p", { class: "hint" }, `A code for ${name} is in the terminal running OpenLine.`) : h("label", {}, "Your name", h("input", { name: "name", autocomplete: "username", value: name, required: true })),
      code
        ? h("label", {}, "Code", h("input", { name: "secret", class: "code", autocomplete: "one-time-code", inputmode: "text", maxlength: "14", required: true, autofocus: true, spellcheck: "false" }))
        : h("label", {}, "Password", h("input", { name: "secret", type: "password", autocomplete: "current-password", required: true, autofocus: !!name })),
      err,
      h("button", { class: "btn primary" }, "Sign in"),
      h("div", { class: "alt" },
        h("button", { type: "button", class: "ghost", onclick: () => signIn("name", name) }, "Back"),
        code ? h("button", { type: "button", class: "ghost", onclick: () => signIn("password", name) }, "Use a password") : null));
  }
  app.replaceChildren(h("main", { class: "signin" }, form));
  form.querySelector("[autofocus]")?.focus();
}

// ------------------------------------------------------------------ the workspace

let shell, side, listEl, detailEl;

async function boot() {
  try {
    const me = await api("/me");
    Object.assign(S, { me: me.staff, csrf: me.csrf, business: me.business, paused: me.paused });
  } catch { return; }
  try { const v = localStorage.getItem("ol-view"); if (v && VIEWS.some(([k]) => k === v)) S.view = v; } catch {}
  side = h("aside", { class: "side" });
  listEl = h("section", { class: "list", "aria-label": "Conversations" });
  detailEl = h("section", { class: "detail", "aria-label": "Conversation" });
  shell = h("div", { class: "shell" }, side, listEl, detailEl);
  app.replaceChildren(shell);
  await refresh();
  live();
}

async function refresh({ detail = true } = {}) {
  const inbox = await api("/inbox?view=" + S.view);
  S.counts = inbox.counts; S.rows = inbox.rows;
  if (!S.sel && S.rows[0] && matchMedia("(min-width: 821px)").matches) S.sel = { kind: S.rows[0].kind, id: S.rows[0].id };
  drawSide(); drawList();
  if (detail) await loadDetail();
}

async function loadDetail() {
  if (!S.sel) { S.detail = null; drawDetail(); return; }
  try {
    S.detail = S.sel.kind === "lead" ? { lead: await api("/leads/" + encodeURIComponent(S.sel.id)) } : { conv: await api("/conversations/" + encodeURIComponent(S.sel.id)) };
  } catch { S.detail = null; S.sel = null; }
  drawDetail();
}

function select(row, open = true) {
  S.sel = { kind: row.kind, id: row.id }; S.mode = null;
  if (open) S.open = true;
  shell.classList.toggle("open", S.open);
  drawList(); loadDetail();
}

function setView(v) {
  S.view = v; S.sel = null; S.mode = null; S.open = false;
  shell.classList.remove("open");
  try { localStorage.setItem("ol-view", v); } catch {}
  refresh();
}

function drawSide() {
  const count = (k) => S.counts[k] ?? 0;
  const navItem = (k, label) => h("button", { "data-v": k, "aria-current": String(S.view === k), onclick: () => setView(k) },
    icon(k), label, h("span", { class: "n" + (k === "approval" && count(k) ? " hot" : "") }, count(k) || ""));
  side.replaceChildren(
    h("div", { class: "head" }, mark(), h("span", { class: "biz" }, S.business),
      h("details", { class: "acct" }, h("summary", { "aria-label": "Account" }, avatar(S.me.name)),
        h("div", { class: "menu" }, h("b", {}, S.me.name), h("span", {}, h("i", { class: "dot" + (S.paused ? " off" : "") }), S.paused ? "Sending paused" : "Sending on"),
          h("button", { class: "btn", onclick: signOut }, "Sign out")))),
    h("nav", { class: "nav" }, VIEWS.slice(0, 5).map(([k, l]) => navItem(k, l)), h("hr"), navItem("leads", "Leads")),
    h("div", { class: "tabs", role: "tablist" }, VIEWS.map(([k, l]) => h("button", { "aria-current": String(S.view === k), onclick: () => setView(k) }, l, count(k) ? h("span", { class: "n" }, count(k)) : null))),
    h("div", { class: "foot" }, avatar(S.me.name), h("div", { class: "who" }, h("b", {}, S.me.name), h("span", {}, h("i", { class: "dot" + (S.paused ? " off" : "") }), S.paused ? "Sending paused" : "Sending on")),
      h("button", { class: "ghost", onclick: signOut }, "Sign out")),
  );
}

async function signOut() { await api("/sign-out", {}); location.reload(); }

function handlerChip(r) {
  return r.handler.kind === "ai"
    ? h("span", { class: "chip ai", title: "The AI is handling this" }, icon("ai"), "AI")
    : h("span", { class: "chip", title: `${r.handler.name} is handling this` }, avatar(r.handler.name), r.handler.name === S.me.name ? "You" : r.handler.name.split(" ")[0]);
}

function drawList() {
  const label = VIEWS.find(([k]) => k === S.view)[1];
  const rows = S.rows.map((r) => h("button", { class: "row", role: "option", "aria-selected": String(!!S.sel && S.sel.id === r.id && S.sel.kind === r.kind), "data-id": r.id, onclick: () => select(r) },
    avatar(r.name),
    h("span", { class: "rmain" },
      h("span", { class: "rtop" }, h("span", { class: "rname" }, r.name), r.company && r.company !== r.name ? h("span", { class: "rco" }, r.company) : h("span", { class: "rco" }), h("span", { class: "rtime" }, when(r.at))),
      h("span", { class: "rlast" }, h("span", { class: "sr" }, CHANNEL[r.channel]), icon(r.channel), h("span", {}, r.lastBy === "ai" && r.kind === "conversation" ? "AI: " : r.lastBy === "staff" ? "Team: " : "", r.last)),
      h("span", { class: "rfoot" },
        r.draft ? h("span", { class: "draftline" }, h("b", {}, "Draft"), h("span", {}, r.draft)) : null,
        r.kind === "lead" && r.leadStatus ? h("span", { class: "status " + r.leadStatus }, leadStatus(r.leadStatus)) : null,
        r.kind === "lead" && !r.draft && S.view === "leads" ? null : r.kind === "lead" ? null : handlerChip(r)))));
  listEl.replaceChildren(
    h("header", {}, h("h1", {}, label), h("span", { class: "n" }, S.rows.length || "")),
    h("div", { class: "rows", role: "listbox", "aria-label": label }, rows.length ? rows : h("div", { class: "empty" }, icon(S.view), h("div", {}, S.view === "approval" ? "Nothing waiting for you." : "Nothing here."))),
  );
}
const leadStatus = (s) => ({ new: "New", contacted: "Contacted", replied: "Replied", qualified: "Qualified", won: "Won", lost: "Lost", do_not_contact: "Do not contact" })[s] || s;

// ------------------------------------------------------------------ detail

function drawDetail() {
  if (!S.detail) {
    detailEl.replaceChildren(h("div", { class: "blank" }, h("div", {}, mark(), h("p", {}, h("kbd", {}, "j"), " ", h("kbd", {}, "k"), " to move"))));
    return;
  }
  if (S.detail.lead) return drawLead(S.detail.lead);
  const d = S.detail.conv;
  const c = d.contact, conv = d.conversation;
  const mine = conv.lead === "staff" && conv.staff === S.me.name;
  const head = h("header", { class: "dhead" },
    h("button", { class: "back", "aria-label": "Back", onclick: back }, icon("back")),
    avatar(c.name),
    h("div", { class: "t" }, h("h2", {}, c.name),
      h("div", { class: "sub" }, c.company && c.company !== c.name ? h("span", {}, c.company) : null, c.phone ? h("span", {}, phone(c.phone)) : null, c.email ? h("span", {}, c.email) : null)),
    h("button", { class: "btn", onclick: markDone, "aria-label": conv.status === "closed" ? "Reopen" : "Mark done" }, icon("done"), h("span", { class: "lbl" }, conv.status === "closed" ? "Reopen" : "Done")));

  const tl = h("div", { class: "tl" });
  let lastDay = "";
  for (const it of d.items) {
    const day = new Date(it.at).toDateString();
    if (day !== lastDay) { tl.append(h("div", { class: "day" }, dayLabel(it.at))); lastDay = day; }
    tl.append(item(it, c));
  }
  const scroll = h("div", { class: "scroll" }, tl);
  detailEl.replaceChildren(head, scroll, composer(d, mine));
  scroll.scrollTop = scroll.scrollHeight;
  if (S.mode) detailEl.querySelector(S.mode.kind === "edit" ? ".draft textarea" : ".reason input")?.focus();
}

function item(it, c) {
  if (it.type === "message") {
    const out = it.by !== "customer";
    const who = it.by === "customer" ? (c.name === "Website visitor" ? "Visitor" : c.name.split(" ")[0]) : it.by === "staff" ? (it.name === S.me.name ? "You" : it.name) : it.by === "ai" ? null : "OpenLine";
    return h("div", { class: `msg ${out ? "out" : "in"} ${it.by}` },
      h("div", { class: "meta" }, it.by === "ai" ? h("span", { class: "ai-tag" }, icon("ai"), "AI") : h("b", {}, who), icon(it.channel), h("span", {}, CHANNEL[it.channel]), h("span", {}, "·"), h("time", { datetime: it.at }, when(it.at, false))),
      h("div", { class: "bub" }, it.text));
  }
  if (it.type === "note") return h("div", { class: "note" }, h("div", { class: "meta" }, `Note from ${it.name} · only the team sees this`), it.text);
  if (it.type === "event") return h("div", { class: "ev " + it.tone }, icon(it.tone === "person" ? "person" : "clock"), h("span", {}, it.text, " · ", when(it.at)));
  if (it.type === "action") {
    return h("div", { class: "action" }, h("span", {}, h("span", { class: "ai-tag" }, icon("agent"), "Request"), " ", h("b", {}, it.title)),
      it.outcome ? h("span", { class: "o" }, it.outcome) : null,
      S.mode && S.mode.kind === "decline" && S.mode.id === it.actionId && S.mode.error ? h("div", { class: "err", role: "alert" }, S.mode.error) : null,
      !it.waiting ? null
        : S.mode && S.mode.kind === "decline" && S.mode.id === it.actionId
          ? h("form", { class: "reason", onsubmit: (e) => { e.preventDefault(); const r = e.target.elements.reason.value.trim(); if (r.length < 3) { S.mode.error = "Say why in a few words."; return drawDetail(); } decideAction(it.actionId, false, r); } },
              h("input", { name: "reason", placeholder: "Why not? One line", maxlength: "500", "aria-label": "Reason", autocomplete: "off", onkeydown: (e) => { if (e.key === "Escape") cancel(); } }),
              h("button", { class: "btn primary" }, "Decline"), h("button", { type: "button", class: "btn", onclick: cancel }, "Cancel"))
          : h("div", { class: "acts" },
              h("button", { class: "btn primary", onclick: () => decideAction(it.actionId, true) }, icon("check"), "Approve"),
              h("button", { class: "btn", onclick: () => setMode("decline", { id: it.actionId }) }, icon("x"), "Decline")));
  }
  return draftCard(it.draft);
}

function draftCard(a) {
  const word = SEND_WORD[a.channel] || a.channel;
  const by = a.author === "assistant" ? "Your assistant" : a.author === "ai" ? "AI" : "OpenLine";
  if (a.status !== "pending") {
    if (a.status === "rejected" && /^Edited before sending/.test(a.reason || "")) return h("div", { class: "ev person" }, icon("pen"), h("span", {}, `${a.decidedBy} edited the AI's draft before sending · ${when(a.decidedAt || a.createdAt)}`));
    const status = {
      sent: `Approved by ${a.decidedBy} · Sent`,
      sending: "Sending…",
      approved_manual: `Approved by ${a.decidedBy} · Not sent: ${word}s aren't connected here, so send it yourself`,
      rejected: `Rejected by ${a.decidedBy}: ${a.reason || ""}`,
      blocked: "Stopped by the send gate",
      failed: "Couldn't be sent",
    }[a.status] || a.status;
    return h("div", { class: "msg out ai" + (a.status === "rejected" || a.status === "blocked" ? " faded" : "") },
      h("div", { class: "meta" }, h("span", { class: "ai-tag" }, icon("ai"), by === "AI" ? "AI" : by), icon(a.channel === "call" ? "call" : a.channel), h("span", {}, status)),
      h("div", { class: "bub" }, a.subject ? a.subject + "\n\n" : "", a.body),
      a.status === "approved_manual" ? h("button", { class: "ghost", onclick: () => navigator.clipboard?.writeText(a.body).then(() => toast("Copied.")) }, icon("copy"), " Copy text") : null);
  }
  const editing = S.mode && S.mode.id === a.id && S.mode.kind === "edit";
  const rejecting = S.mode && S.mode.id === a.id && S.mode.kind === "reject";
  const card = h("article", { class: "draft", "data-draft": a.id, "aria-label": `Draft ${word} waiting for approval` },
    h("div", { class: "top" }, icon("approval"), h("b", {}, "Needs approval"), h("span", {}, `${by} drafted this ${word} · ${when(a.createdAt)}`), h("span", { class: "to" }, phone(a.to))),
    a.subject ? h("div", { class: "subj" }, a.subject) : null,
    editing ? h("textarea", { "aria-label": "Edit the message", onkeydown: (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveEdit(a); } }, a.body) : h("div", { class: "text" }, a.body),
    h("div", { class: "checks", "aria-label": "Send gate checks" }, editing ? null : (a.checks || []).map((k) => h("span", { class: k.ok ? "" : "bad" }, h("span", { class: k.ok ? "y" : "w", "aria-label": k.ok ? "passed" : "warning" }, k.ok ? "✓" : "⚠"), k.label))),
    S.mode && S.mode.id === a.id && S.mode.error ? h("div", { class: "err", role: "alert" }, S.mode.error) : null,
    rejecting
      ? h("form", { class: "reason", onsubmit: (e) => { e.preventDefault(); reject(a, e.target.elements.reason.value); } },
          h("input", { name: "reason", placeholder: "Why not? The AI learns from this", maxlength: "500", "aria-label": "Reason", autocomplete: "off", onkeydown: (e) => { if (e.key === "Escape") cancel(); } }),
          h("button", { class: "btn primary" }, "Reject"), h("button", { type: "button", class: "btn", onclick: cancel }, "Cancel"))
      : editing
        ? h("div", { class: "acts" }, h("button", { class: "btn primary", onclick: () => saveEdit(a) }, icon("check"), "Send edited"), h("button", { class: "btn", onclick: cancel }, "Cancel"))
        : h("div", { class: "acts" },
            h("button", { class: "btn primary", onclick: () => approve(a), disabled: S.busy }, icon("check"), "Approve", h("kbd", {}, "a")),
            h("button", { class: "btn", onclick: () => setMode("edit", a) }, icon("pen"), "Edit", h("kbd", {}, "e")),
            h("span", { class: "sp" }),
            h("button", { class: "btn danger", onclick: () => setMode("reject", a) }, icon("x"), "Reject", h("kbd", {}, "r"))));
  return card;
}

function composer(d, mine) {
  const conv = d.conversation;
  const first = d.contact.name.split(" ")[0];
  if (conv.status === "closed") return h("footer", { class: "composer" }, h("div", { class: "in" }, h("div", { class: "bar" }, icon("done"), "Marked done.")));
  if (!mine) {
    return h("footer", { class: "composer" }, h("div", { class: "in" }, h("div", { class: "bar" },
      conv.lead === "ai" ? [h("i", { class: "pulse" }), h("span", {}, `The AI is looking after ${first}`)] : [avatar(conv.staff, "av sm"), h("span", {}, `${conv.staff} is handling this`)],
      h("span", { class: "sp" }),
      h("button", { class: "btn", onclick: takeOver }, icon("person"), "Take over", h("kbd", {}, "t")))));
  }
  const via = d.replyVia;
  const ta = h("textarea", { placeholder: via ? (via.channel === "web" ? "Reply in their website chat" : `Reply by ${SEND_WORD[via.channel]} to ${phone(via.to)}`) : "They have no number or email", disabled: !via, "aria-label": "Your reply",
    onkeydown: (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); } });
  async function send() {
    const text = ta.value.trim();
    if (!text) return;
    try {
      const r = await api(`/conversations/${conv.id}/reply`, { text });
      if (r.status === "blocked") return toast("Not sent: " + r.reasons.map((x) => x.message).join(" "));
      toast(r.status === "chat" ? "Sent to their chat." : r.status === "sent" ? "Sent." : `Saved. ${SEND_WORD[via.channel]}s aren't connected here, so send it yourself too.`);
      refresh();
    } catch (x) { toast(x.message); }
  }
  return h("footer", { class: "composer" }, h("div", { class: "in" },
    h("div", { class: "bar" }, avatar(S.me.name, "av sm"), h("span", {}, `You're handling this. The AI is paused.`), h("span", { class: "sp" }),
      h("button", { class: "btn", onclick: handBack }, icon("ai"), "Hand back to AI")),
    ta,
    h("div", { class: "bar" }, h("span", { class: "sp" }), h("button", { class: "btn primary", onclick: send, disabled: !via }, "Send", h("kbd", {}, "⌘↵")))));
}

function drawLead(L) {
  const c = L.contact;
  const head = h("header", { class: "dhead" },
    h("button", { class: "back", "aria-label": "Back", onclick: back }, icon("back")),
    avatar(c.name),
    h("div", { class: "t" }, h("h2", {}, c.name), h("div", { class: "sub" }, c.company ? h("span", {}, c.company) : null, c.email ? h("span", {}, c.email) : null, c.phone ? h("span", {}, phone(c.phone)) : null)),
    L.lead ? h("span", { class: "status " + L.lead.status }, leadStatus(L.lead.status)) : null,
    L.conversationId ? h("button", { class: "btn", onclick: () => { S.sel = { kind: "conversation", id: L.conversationId }; loadDetail(); } }, "Conversation") : null);
  const pending = L.drafts.filter((x) => x.status === "pending");
  const past = L.drafts.filter((x) => x.status !== "pending");
  const body = h("div", { class: "lead" },
    L.lead ? h("section", { class: "card" }, h("h3", {}, "Why them, why now"), h("p", {}, L.lead.summary)) : null,
    L.lead && L.lead.sources.length ? h("section", { class: "card" }, h("h3", {}, "Sources"), h("ul", { class: "srcs" }, L.lead.sources.map((s) => h("li", {}, s)))) : null,
    pending.length || past.length ? h("section", { class: "drafts" }, pending.map(draftCard), past.map(draftCard)) : null,
    h("section", { class: "card" }, h("h3", {}, "Follow-up"),
      L.followUps.length ? L.followUps.map((f) => h("div", { class: "fu" }, h("time", { datetime: f.on }, niceDate(f.on)), h("span", {}, f.note)))
        : h("p", { class: "fu" }, h("span", {}, pending.length ? "Set once the first message goes." : "None booked."))),
    h("section", { class: "card" }, h("h3", {}, "Recipient"), h("p", {}, c.recipientType === "company" ? "A company, so business rules apply." : c.recipientType === "individual" ? "An individual, so consent rules apply." : "Not yet known if a company. Treated as an individual.")));
  const scroll = h("div", { class: "scroll" }, body);
  detailEl.replaceChildren(head, scroll);
  if (S.mode) detailEl.querySelector(S.mode.kind === "edit" ? ".draft textarea" : ".reason input")?.focus();
}

// ------------------------------------------------------------------ actions

const pendingDraft = () => {
  const d = S.detail;
  if (!d) return null;
  if (d.lead) return d.lead.drafts.find((x) => x.status === "pending") || null;
  return d.conv.items.find((x) => x.type === "draft" && x.draft.status === "pending")?.draft || null;
};
function setMode(kind, a) { S.mode = { kind, id: a.id }; drawDetail(); }
function cancel() { S.mode = null; drawDetail(); }
function back() { S.open = false; shell.classList.remove("open"); S.mode = null; }

async function run(fn, ok) {
  if (S.busy) return;
  S.busy = true;
  const at = S.rows.findIndex((r) => S.sel && r.id === S.sel.id && r.kind === S.sel.kind);
  try {
    const r = await fn();
    if (r && r.status === "blocked") { toast("The send gate stopped it: " + r.reasons.map((x) => x.message).join(" ")); }
    else if (ok) toast(typeof ok === "function" ? ok(r) : ok);
    S.mode = null;
  } catch (x) {
    if (S.mode) { S.mode.error = x.message; } else toast(x.message);
  } finally {
    S.busy = false;
    await refresh({ detail: false });
    // If the open item left this view (approved, rejected, taken over), move to the next one, as a mail client does.
    const still = S.rows.some((r) => S.sel && r.id === S.sel.id && r.kind === S.sel.kind);
    if (!still && at >= 0 && S.rows.length && !S.open) { const n = S.rows[Math.min(at, S.rows.length - 1)]; S.sel = { kind: n.kind, id: n.id }; drawList(); }
    await loadDetail();
  }
}
const sentWord = (a, r) => r.status === "sent" ? "Approved and sent." : r.status === "approved_manual" ? `Approved. ${SEND_WORD[a.channel][0].toUpperCase() + SEND_WORD[a.channel].slice(1)}s aren't connected here, so send it yourself.` : "Done.";
const approve = (a) => run(() => api(`/approvals/${a.id}/approve`, { hash: a.hash }), (r) => sentWord(a, r));
function reject(a, reason) {
  if ((reason || "").trim().length < 3) { S.mode.error = "Say why in a few words."; return drawDetail(); }
  run(() => api(`/approvals/${a.id}/reject`, { reason }), "Rejected. The AI will learn from your reason.");
}
function saveEdit(a) {
  const text = detailEl.querySelector(".draft textarea")?.value ?? "";
  run(() => api(`/approvals/${a.id}/edit`, { body: text, hash: a.hash }), (r) => sentWord(a, r));
}
const convId = () => S.detail?.conv?.conversation.id;
const takeOver = () => convId() && run(() => api(`/conversations/${convId()}/take-over`, {}), "You've taken over. The AI is paused here.");
const handBack = () => convId() && run(() => api(`/conversations/${convId()}/hand-back`, {}), "Handed back to the AI.");
const markDone = () => convId() && run(() => api(`/conversations/${convId()}/done`, {}), null);
const decideAction = (actionId, approved, reason) => convId() && run(() => api(`/conversations/${convId()}/actions/${encodeURIComponent(actionId)}`, { approved, reason }), approved ? "Approved." : "Declined.");

// ------------------------------------------------------------------ keyboard: j/k move, a approve, e edit, r reject, t take over

document.addEventListener("keydown", (e) => {
  if (!S.me || !shell || e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "");
  if (e.key === "Escape") { if (S.mode) cancel(); else if (S.open) back(); return; }
  if (typing) return;
  const i = S.rows.findIndex((r) => S.sel && r.id === S.sel.id && r.kind === S.sel.kind);
  const draft = pendingDraft();
  if (e.key === "j" || e.key === "k") {
    const next = S.rows[Math.max(0, Math.min(S.rows.length - 1, i + (e.key === "j" ? 1 : -1)))];
    if (next) { select(next, S.open); listEl.querySelector(`[data-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: "nearest" }); }
  } else if (e.key === "a" && draft) approve(draft);
  else if (e.key === "e" && draft) { e.preventDefault(); setMode("edit", draft); }
  else if (e.key === "r" && draft) { e.preventDefault(); setMode("reject", draft); }
  else if (e.key === "t" && S.detail?.conv) takeOver();
  else return;
  e.preventDefault();
});

// ------------------------------------------------------------------ live updates (server-sent events, with a slow poll as a fallback)

function live() {
  let timer;
  const soon = () => {
    clearTimeout(timer);
    // Don't redraw the conversation under someone who is typing; the list still updates.
    timer = setTimeout(() => refresh({ detail: !S.mode && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || "") }), 250);
  };
  try { new EventSource("/staff/api/stream").addEventListener("change", soon); } catch {}
  setInterval(soon, 30000); // the MCP connector runs in its own process, so its drafts arrive this way
}

boot().catch(() => {});
