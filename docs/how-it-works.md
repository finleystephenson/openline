# How it works

OpenLine is one small server. Three channels come in, one conversation per person is kept, and Claude decides each reply.

## One message, start to finish

1. **A message arrives.** From the website chat, a text (Twilio posts it to `/twilio/sms`), an email (read over IMAP) or a call (Twilio turns the caller's speech into text and sends it over a websocket to `/twilio/relay`). Texts and emails are saved to the inbox first (see below), so they survive a crash.
2. **It finds the person and their conversation.** People are matched by phone number or by a browser ID. A web visitor who gives their number for "text me" is merged into one person, so their history follows them.
3. **It checks the limits.** Messages per conversation, conversations per day, and the daily spend cap. Over a limit, it sends the booking link instead.
4. **Claude writes the reply.** It gets:
   - the instructions (`src/brain/prompt.ts`): who it is, how to behave, what never to do
   - the business's facts (`facts.md`)
   - a short style note for the channel: a phone reply is two short sentences, a text stays under 300 characters
   - the conversation so far
5. **Claude may use a tool.** It can hand over to the owner, send the booking link, save an enquiry, or end a call. The code runs the tool, gives Claude the result, and Claude carries on. Actions only happen through tools, so it can't claim to have done something it hasn't.
6. **The reply goes back** as it's written: streamed into the chat, sent as a text, or spoken on the call.
7. **Everything is saved** in one SQLite file: people, conversations, messages, events and spend.

## Texts and emails: the inbox and the outbox

Chat and calls are live: the person is waiting on the other end, so they are answered in the request. Texts and emails are not, so they go through a small always-on loop (the shape Anthropic describes in "Building always-on agents"):

- **Inbox** (`src/core/inbox.ts`, table `inbound_events`). Each text or email is written to SQLite before Twilio gets its answer or the mail is marked read. The provider's id (MessageSid, Message-ID) is unique, so Twilio retrying a webhook adds nothing.
- **One worker per sender.** One number's texts are handled one run at a time, in order; different people run side by side.
- **Batching.** A run starts 3 seconds after a sender's last text (`OPENLINE_BATCH_MS`; never more than 10 seconds after the first), and takes everything they sent, so "Hi" then "are you open Saturday?" gets one reply.
- **Recovery.** On start-up, texts a stopped server had half-handled are run again. A re-run is safe: a message already on the timeline isn't added twice, the AI only runs on what it hasn't answered, and the reply carries an outbox key (`dedupeKey`) so it can't be sent twice.
- **Retries.** A run that fails (the model API is down) is retried twice, 30 and 60 seconds later, then marked `failed` with the error.
- **Outbox.** Every outgoing message is a row in `approvals`, written before the transport is called. See "Recovery after a crash" in [THREAT_MODEL.md](THREAT_MODEL.md).

One server process reads one database's inbox. The MCP connector runs in its own process and never handles inbound messages.

## Choices worth knowing

| Choice | Why |
|---|---|
| Claude Sonnet 5.5 for chat and text | Answered best in testing (88% against Haiku's ~80%), still under a penny a conversation. |
| Claude Haiku 5.5 for the phone | Starts speaking about a second sooner. On a call, speed matters more than polish. |
| The cache is kept warm on the phone model | Claude's prompt cache expires after five idle minutes; a tiny request every four and a half keeps the first answer of a call fast. |
| Facts in one plain file, not a database or search index | A small business's facts fit easily in one prompt. Nothing to set up, and the owner can read and edit it. |
| Handover by text to the owner's mobile | Owner-led businesses live on their phones, not in a helpdesk. Replying to the text answers the customer. |
| Twilio ConversationRelay for calls | Twilio handles speech-to-text, the voice and interruptions, so the server only deals in text. |
| No framework for the AI loop | The whole conversation loop is about 130 lines in `src/brain/turn.ts`. Easy to read, easy to change. |

## Testing

`evals/cases.json` holds 38 conversations: everyday questions, edge cases, requests for a person, attempts to break the rules, and vague messages. `pnpm eval` replays each one through the real code (with texting switched off) and grades it two ways:

- **Code checks** for things that must never slip: a handover happened when asked, no price was quoted, no instructions leaked, texts stayed short, the first reply said it's an AI.
- **A judge** (Claude Opus 5.5) reads each conversation against the same instructions and says whether it was a good answer, and why not if it wasn't.

Results are saved in `evals/results/`, so you can compare before and after a change.

`pnpm latency` measures how long a caller waits for the first words of each reply.
