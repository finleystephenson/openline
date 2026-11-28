// Adds staff and sets passwords, from the terminal only (there is no web sign-up, on purpose: see auth.ts).
//   pnpm staff list
//   pnpm staff add "Priya Shah"
//   echo 'a long password' | pnpm staff password "Priya Shah"     (or run it and type the password, then Ctrl-D)

import { text } from "node:stream/consumers";
import { loadSettings } from "../settings.ts";
import { GateKeys } from "../gate-api.ts";
import { StaffAuth } from "./auth.ts";

const [cmd, name, arg3] = process.argv.slice(2);
// Gate API keys (docs/gate-api.md) are made here, in the terminal, for the same reason staff are: no web route can mint access.
if (cmd === "gate-key") {
  const keys = new GateKeys(loadSettings().env.DATABASE_PATH);
  try {
    if (name === "list") for (const k of keys.list()) console.log(`${k.name}${k.revoked ? " (revoked)" : ""}  made ${k.createdAt.slice(0, 10)}  last used ${k.lastUsedAt?.slice(0, 10) ?? "never"}`);
    else if (name === "add" && arg3) console.log(`Key for "${arg3}" (shown once, store it in the tool's secrets):\n${keys.add(arg3)}`);
    else if (name === "revoke" && arg3) console.log(keys.revoke(arg3) ? `Key "${arg3}" no longer works.` : `No active key called "${arg3}".`);
    else console.log('Use: pnpm staff gate-key list | add "Name" | revoke "Name"');
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  } finally {
    keys.close();
  }
  process.exit();
}
const auth = new StaffAuth(loadSettings().env.DATABASE_PATH);
try {
  if (cmd === "list") for (const s of auth.list()) console.log(s.name);
  else if (cmd === "add" && name) console.log(`${auth.add(name).name} can now sign in at /staff.`);
  else if (cmd === "password" && name) {
    const who = auth.byName(name);
    if (!who) throw new Error(`No one called "${name}". Add them first: pnpm staff add "${name}"`);
    if (process.stdin.isTTY) console.error("Type the password, then press Ctrl-D:");
    auth.setPassword(who.id, (await text(process.stdin)).replace(/\r?\n$/, ""));
    console.log(`Password set for ${who.name}. Their other sessions were signed out.`);
  } else console.log('Use: pnpm staff list | add "Name" | password "Name"');
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  auth.close();
}
