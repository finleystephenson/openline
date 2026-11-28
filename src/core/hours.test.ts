import assert from "node:assert/strict";
import { test } from "node:test";
import { limitSentences, openingFact, type OpeningHours } from "./hours.ts";

// Monday to Friday 8am to 5:30pm, Saturday 8am to 1pm, closed Sunday.
const hours: OpeningHours = [
  { dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"], opens: "08:00", closes: "17:30" },
  { dayOfWeek: ["Saturday"], opens: "08:00", closes: "13:00" },
];
const at = (iso: string) => openingFact(hours, new Date(iso), "Europe/London");

test("open on a weekday morning", () => assert.equal(at("2026-11-26T10:00:00Z"), "The business is open now, until 5:30pm today."));
test("closed at night: next opening is tomorrow", () => assert.match(at("2026-11-26T22:00:00Z"), /closed now.*tomorrow \(Friday\) at 8am/));
test("closed before opening: opens today", () => assert.match(at("2026-11-26T06:00:00Z"), /closed now.*today \(Thursday\) at 8am/));
test("Friday evening: next opening is Saturday", () => assert.match(at("2026-11-27T19:00:00Z"), /tomorrow \(Saturday\) at 8am/));
test("Saturday afternoon: closed Sunday, opens Monday", () => assert.match(at("2026-11-28T14:00:00Z"), /on Monday \(Monday\) at 8am|on Monday at 8am/));
test("Sunday is closed all day", () => assert.match(at("2026-11-29T11:00:00Z"), /closed now.*Monday/));
test("Saturday morning is open until 1pm", () => assert.equal(at("2026-11-28T09:00:00Z"), "The business is open now, until 1pm today."));
test("uses the business's timezone, summer time included", () => {
  // 07:30 UTC in July is 08:30 in London: open. In November the same UTC time is 07:30: closed.
  assert.match(openingFact(hours, new Date("2026-07-15T07:30:00Z"), "Europe/London"), /open now/);
  assert.match(openingFact(hours, new Date("2026-11-18T07:30:00Z"), "Europe/London"), /closed now/);
});
test("no hours, no claim", () => assert.equal(openingFact([], new Date(), "Europe/London"), ""));

test("limitSentences cuts at a sentence end", () => {
  assert.equal(limitSentences("One. Two! Three?", 2), "One. Two!");
  assert.equal(limitSentences("It costs £2.50 today. Fine.", 2), "It costs £2.50 today. Fine.");
  assert.equal(limitSentences("Just one", 2), "Just one");
});
