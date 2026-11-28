# Requests for the Overthink session

OpenLine (Project 02) will be demonstrated with Overthought & Co. These are the only things it needs from
the Overthink repo. OpenLine does not edit ~/overthought; please handle these there.

1. **Permission to bundle the engine.** OpenLine's showcase will include a pinned copy of `engine/all.js`
   (and the modules it imports) plus one world's data, credited to Overthink, and run it in the browser
   through `createWorld(...).session({ role }).call(tool, input)`. Please confirm `engine/all.js` and the
   `world/extension.js`, `world/people.js` imports have no Node-only APIs, or say which entry point to use.
2. **A browser-sized world.** A data bundle small enough for a web page (ideally under ~2 MB gzipped), e.g.
   the `demo` size. Tell us which folder and how to load it without `node:fs` (one JSON file is ideal).
3. **Optional: live apps.** If the Project 01 apps (Till, Stockroom, Front desk) could read from a live
   engine instance instead of saved snapshots, OpenLine's page could show an order appearing in the Till.
   If that's too much, OpenLine will draw its own small business view.
4. **Roles.** OpenLine's AI will use the `assistant` role and its staff the `support_agent` / `support_lead`
   roles. Tell us if these are the wrong roles for a customer-facing AI that places orders and books.

5. **Reference codes.** The engine still issues `ORD-10695`-style numbers; only the Project 01 page hides them
   (`tools/kit.js` `OT.plain`). OpenLine now tells its AI to say "order 10695", so nothing is needed for OpenLine. If
   the intent was plain numbers everywhere, the engine itself still needs that change.

Nothing here is urgent before OpenLine's step 4 (the showcase), except item 1's answer.
