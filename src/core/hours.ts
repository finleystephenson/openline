// Opening hours as plain code. The model is told "open now" or "closed now, next opens Friday at 08:00" as a fact,
// because left to guess it will say a garage is shut at 10pm on a Saturday morning. No bank holidays: a business that
// closes on one says so in its own facts.

export type OpeningHours = { dayOfWeek: string[]; opens: string; closes: string }[];

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The business's local weekday and minutes since midnight, read from the instant in its timezone (handles BST). */
function localParts(now: Date, timeZone: string): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { day: DAYS.indexOf(get("weekday")), minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** "08:00" to "8am", "17:30" to "5:30pm". */
export function spoken(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2)), m = hhmm.slice(3, 5);
  return `${h % 12 || 12}${m === "00" ? "" : ":" + m}${h < 12 ? "am" : "pm"}`;
}

/** A one-line fact for the model: open or closed right now, and when it next opens (or closes). Empty if no hours known. */
export function openingFact(hours: OpeningHours, now: Date, timeZone: string): string {
  if (hours.length === 0) return "";
  const { day, minutes } = localParts(now, timeZone);
  const slots = hours.flatMap((h) => h.dayOfWeek.map((d) => ({ day: DAYS.indexOf(d), from: toMinutes(h.opens), to: toMinutes(h.closes) }))).filter((s) => s.day >= 0);
  const today = slots.find((s) => s.day === day && minutes >= s.from && minutes < s.to);
  if (today) return `The business is open now, until ${spoken(fmt(today.to))} today.`;
  // Search forward up to a week for the next opening (later today counts).
  for (let ahead = 0; ahead <= 7; ahead++) {
    const d = (day + ahead) % 7;
    const next = slots.filter((s) => s.day === d && (ahead > 0 || s.from > minutes)).sort((a, b) => a.from - b.from)[0];
    if (next) {
      const when = ahead === 0 ? "today" : ahead === 1 ? "tomorrow" : "on";
      const name = ahead > 1 ? DAYS[d] : `(${DAYS[d]})`;
      return `The business is closed now. It next opens ${when} ${name} at ${spoken(fmt(next.from))}.`;
    }
  }
  return "The business is closed now.";
}

const fmt = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

/** The first `max` sentences of a spoken reply. Cuts only at a sentence end, so nothing is left half-said. */
export function limitSentences(text: string, max: number): string {
  const sentences = text.trim().split(/(?<=[.!?])\s+/);
  return sentences.length <= max ? text.trim() : sentences.slice(0, max).join(" ");
}

/** The line the AI is shown at the start of every turn: the local date and time, plus the opening fact if hours are known. */
export function timeLine(now: Date, timeZone: string, hours?: OpeningHours): string {
  const when = now.toLocaleString("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const open = hours ? openingFact(hours, now, timeZone) : "";
  return `[OpenLine] It's ${when}.${open ? " " + open : ""}`;
}
