// Writes the business's machine-readable profile to a folder, to copy onto its own website:
//   pnpm export-profile [folder]   (default: ./profile-out)
// llms.txt goes at the site root; the JSON-LD goes in a <script type="application/ld+json"> tag (snippet.html has it ready).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { businessJsonLd, llmsTxt } from "./agents/profile.ts";
import { loadSettings } from "./settings.ts";

const s = loadSettings();
const dir = process.argv[2] ?? "profile-out";
const base = s.env.PUBLIC_URL?.replace(/\/$/, "") ?? "";
const ld = JSON.stringify(businessJsonLd(s), null, 2).replace(/</g, "\\u003c"); // so the data can never close the script tag
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "llms.txt"), llmsTxt(s, base));
writeFileSync(join(dir, "business.jsonld"), ld + "\n");
writeFileSync(join(dir, "snippet.html"), `<script type="application/ld+json">\n${ld}\n</script>\n`);
console.log(`Wrote llms.txt, business.jsonld and snippet.html to ${dir}/`);
