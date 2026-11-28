# Customers' AI agents

More customers now ask an AI assistant to find a business, check its hours and book it for them. OpenLine answers those assistants the same careful way it answers people.

## What an agent can do

| | | |
|---|---|---|
| Ask | `POST /agent/v1/ask` | Services, hours, prices, policies. |
| Request | `POST /agent/v1/request` | A booking or quote for a person. |
| Read | `GET /llms.txt`, `GET /business.jsonld` | The business, written for machines. |

Every call says who the agent is (`agent.name`) and who it acts for (`agent.actsFor`).

## The rules

- **Only the business's own words.** Answers are sections of your `facts.md`, copied word for word, each with a `source`. If you haven't written it down, the answer is `unknown`. No AI model is involved, so there is nothing to talk into inventing something.
- **Nothing is booked by an agent.** A request returns a confirm link. The *person* opens it and says yes. Then someone at the business decides. Opening the link alone does nothing.
- **Agents are strangers.** Their text is treated as data, calls are rate-limited, and the owner can see what each one asked. Names are labels unless you register the agent (see below).

## Example

Ask:

```json
POST /agent/v1/ask
{ "agent": { "name": "Helper", "actsFor": "Alex" }, "question": "When are you open on Saturday?" }
```

Answer:

```json
{
  "status": "known",
  "answers": [{
    "topic": "Opening hours",
    "answer": "Monday to Friday 8am to 5:30pm. Saturday 8am to 1pm. Closed Sunday.",
    "source": { "file": "facts.md", "section": "Opening hours", "id": "opening-hours" }
  }],
  "agent": { "name": "Helper", "actsFor": "Alex", "verified": false }
}
```

Request a booking:

```json
POST /agent/v1/request
{ "agent": { "name": "Helper", "actsFor": "Alex" }, "kind": "booking",
  "person": { "name": "Alex Smith" }, "service": "MOT", "when": "Thursday morning" }
```

```json
202 { "status": "needs_person_confirmation",
      "message": "Not booked yet. Ask Alex Smith to open the confirm link and say yes. Then a person at Harbour Garage will review it.",
      "confirmUrl": "https://your-domain/agent/confirm/...", "expiresAt": "..." }
```

## Settings

- `agent_booking` and `agent_quote` in the `policy` of `business.json`. They default to `customer` (the person confirms). Set one to `never` to stop taking that kind of request. Nothing an agent does can be `auto`.
- `OPENLINE_AGENT_KEYS="Name=secret,Other=secret"` in `.env` registers agents. A registered name must send `Authorization: Bearer <secret>`, and gets a higher limit.
- `PUBLIC_URL` makes the confirm links point at your real address.

Everything in `facts.md` except sections written for your own AI (for example "what the assistant must not do") can be shown to agents, so write it as if it were public.

## Review what agents asked

Your assistant (with the connector) has `openline_list_agent_requests`, `openline_agent_ask` (see what an outside agent would be told) and `openline_business_profile`. Confirmed requests also show up as leads whose source starts `agent:`. See [the enquiries skill](../skills/enquiries/SKILL.md).

## Be found

`pnpm export-profile` writes `llms.txt`, `business.jsonld` and a ready `snippet.html` for your own website. How this helps, and what is still unproven: [how AI assistants find businesses](ai-finding-businesses.md). Safety: [threat model](THREAT_MODEL.md), threats 20 to 26.
