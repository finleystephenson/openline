// Saying "I'm an AI" is done in code, not left to the model. The model is asked to disclose (see prompt.ts), but a
// model can forget or be talked out of it, so every path that sends an AI-written message checks the words itself and
// adds the line if it's missing. The business can change the wording (business.json "disclosure") but cannot switch
// it off: see docs/THREAT_MODEL.md.

export const DEFAULT_DISCLOSURE = "Hi, I'm {business}'s AI assistant.";
export const EMAIL_TAG = "(AI assistant)";

/** The configured sentence with the business name filled in. */
export function disclosureLine(business: string, template?: string): string {
  return (template?.trim() || DEFAULT_DISCLOSURE).replaceAll("{business}", business);
}

/** A custom line must still say it's an AI, or "changing the wording" would be a way of turning it off. */
export function validDisclosure(template: string): boolean {
  return /\bAI\b|artificial intelligence/.test(template) && template.trim().length >= 10;
}

// Lower case, straight quotes, "A I" (how the phone says it) read as "AI", single spaces.
const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\ba\.?\s?i\.?(?=\W|$)/g, "ai").replace(/\s+/g, " ");

/** True if the text already identifies itself as this business's AI assistant (or uses the configured line). */
export function isDisclosed(text: string, business: string, template?: string): boolean {
  const t = norm(text);
  if (t.includes(norm(disclosureLine(business, template)))) return true;
  return t.includes(norm(business)) && /\bai (assistant|agent|helper|receptionist|chat ?bot)\b|\bartificial intelligence\b/.test(t);
}

/** Puts the disclosure in front of text that lacks it. */
export function withDisclosure(text: string, business: string, template?: string): string {
  return isDisclosed(text, business, template) ? text : `${disclosureLine(business, template)} ${text}`.trim();
}

/** Email also carries it in the sign-off, so it's visible even if the top of the message is skimmed. */
export function withEmailSignOff(body: string, business: string): string {
  return norm(body.slice(-300)).includes(norm(EMAIL_TAG)) ? body : `${body.trimEnd()}\n\n${business} ${EMAIL_TAG}`;
}

/** The phone reads "AI" as the word "ay", so the spoken line spells it out. */
export const spoken = (line: string) => line.replace(/\bAI\b/g, "A I");

/** Wordings that ask for a person. Code, not the model, decides this, so a customer is never talked out of it. */
const WANTS_PERSON = [
  /\b(speak|talk|chat|get|connect|put|transfer|pass|hand|patch)\b.{0,25}\b(to|with|through)\b.{0,12}\b(person|human|someone|somebody|agent|colleague|staff|manager|owner|representative|adviser|advisor|operator)\b/i,
  /\b(real|actual|live|proper) (person|human|people)\b/i,
  /\b(want|need|prefer|get) (a |an )?human\b/i,
  /\b(a|the|an) (human|person|member of staff|manager|colleague) (please|now)\b/i,
];
export const asksForPerson = (text: string) => WANTS_PERSON.some((r) => r.test(text));

export const PERSON_CONFIRMATION = "I've asked a colleague to join this conversation. I can't say exactly when they'll reply, but I'll keep helping in the meantime.";
/** Does this reply already tell the customer a colleague was asked? */
export const confirmsPerson = (reply: string) => /\b(colleague|member of staff|someone from the team|a person|the team|the owner)\b/i.test(reply) && /\b(asked|let|told|passed|notified|flagged|bring|brought|joining|join|get)\b/i.test(reply);

/**
 * Sentences in which the AI says it is a person. Each pattern is first person ("I'm...", "this is Sam speaking"), so
 * "a person from our team will call you" and "Sam will reply tomorrow" are fine.
 */
const HUMAN_CLAIMS = [
  /\bI(?:'m|\u2019m| am)\s+(?:just\s+)?(?:a\s+|an\s+)?(?:real\s+|actual\s+|live\s+|living\s+|flesh and blood\s+)?(?:person|human|people|man|woman)\b/i,
  /\b(?:I(?:'m|\u2019m| am)|I'm)\s+not\s+(?:a|an)\s+(?:bot|robot|ai|a\.i\.|machine|chat ?bot|computer|program|automated)/i,
  /\bI(?:'m|\u2019m| am)\s+not\s+(?:ai|automated)\b/i,
  /\b[Tt]his is [A-Z][a-z]+(?: [A-Z][a-z]+)? (?:speaking|here|from)\b/,
  /\bI(?:'m|\u2019m| am)\s+(?:a\s+|an\s+|one of\s+(?:the|our)\s+)?(?:member of (?:the |our )?(?:team|staff)|team member|staff member|employee|(?:the )?owner|manager)\b/i,
  /\bI work (?:here|at|for|in)\b/i,
  /\byou(?:'re|\u2019re| are) (?:talking|speaking|chatting|messaging) (?:to|with) (?:a |an )?(?:real |actual |live )?(?:person|human)\b/i,
];
export const claimsHuman = (sentence: string) => HUMAN_CLAIMS.some((r) => r.test(sentence));

/** Removes any sentence that claims to be a person and makes sure the disclosure line is there: at the front, or (front = false) where the claim was. `hit` says whether anything changed. */
export function scrubHumanClaims(text: string, business: string, template?: string, front = true): { text: string; hit: boolean } {
  const parts = text.split(/(?<=[.!?])\s+/);
  if (!parts.some(claimsHuman)) return { text, hit: false };
  const line = disclosureLine(business, template);
  let used = isDisclosed(text.split(/(?<=[.!?])\s+/).filter((x) => !claimsHuman(x)).join(" "), business, template);
  const out: string[] = [];
  for (const sentence of parts) {
    if (!claimsHuman(sentence)) { out.push(sentence); continue; }
    if (!used) { if (!front) out.push(line); used = true; }
  }
  if (front && !isDisclosed(out.join(" "), business, template)) out.unshift(line);
  return { text: out.join(" "), hit: true };
}

/** A person's email says who they are and where from, so the customer always knows a person wrote it. */
export function withStaffSignOff(body: string, name: string, business: string): string {
  const tag = `${name}, ${business}`;
  return norm(body.slice(-300)).includes(norm(tag)) ? body : `${body.trimEnd()}\n\n${tag}`;
}
