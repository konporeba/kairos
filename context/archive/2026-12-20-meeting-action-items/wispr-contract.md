# Wispr Flow MCP — live contract (S-12 phase 1)

What the plan depends on, checked against Wispr's live servers on 2026-12-20: discovery first,
then a real sign-in with the owner's account through `spike/wispr-spike.ts` (which uses the real
`supabase/functions/_shared/wispr.ts`). Where third-party listings disagree, this file wins.
Raw replies (tokens, real meetings) stay in the gitignored `spike/out/`. The committed
fixtures in `supabase/functions/meeting-notes/fixtures/` are synthetic copies of the live shapes.

## OAuth

| Item | Value |
| --- | --- |
| MCP server | `https://api.wisprflow.ai/connect/mcp` (protected-resource metadata confirms it as `resource`) |
| Authorization endpoint | `https://mcp-auth.wisprflow.com/oauth2/authorize` |
| Token endpoint | `https://mcp-auth.wisprflow.com/oauth2/token` |
| Dynamic Client Registration | offered: `https://mcp-auth.wisprflow.com/oauth2/register` |
| Scopes | `openid offline_access` |
| Client type | public: no client secret, token auth method `none` |
| Owner's account | authorises (sign-in finished; tokens issued) |
| Refresh token | issued |
| Access token lifetime | 24 hours |
| Refresh rotation | **yes**: every refresh returns a new refresh token, so the old one must be replaced before anything else (handled: `connectWispr` saves first; a lost race re-reads the store) |

## Tools

The server is **not read-only any more**: besides 21 tools annotated `readOnlyHint`, it offers
write tools (`add_to_meeting_notes`, `edit_meeting_notes`, folder tools, `edit_memory`). Kairos
never acts outside the app, so `mcpSession.callTool` refuses anything outside `READ_TOOLS`
(`search_meetings`, `get_meeting`, `get_meeting_participants_enriched`), with a test.

| Tool | Arguments used | Notes |
| --- | --- | --- |
| `search_meetings` | `since`, `until`, `sort: 'start'`, `limit` (≤ 200, default 25), `cursor` | `since`/`until` filter on the meeting's **start** (calendar start, else creation time), half-open. Reply: `{ meetings[], count, has_more, next_cursor?, note }`. A meeting: `id` (UUID), `title`, `content_excerpt`, `finalized` (bool), `has_transcript`, `attendees[]` (≤ 5), `start`, `end`, `modified_at` (ISO, `…Z`), `share_link`, `shared` (true for another person's meeting), `folders?` |
| `get_meeting` | `meeting_id` | Reply: the same fields plus `content` (the owner's notes, markdown, character-bounded), `summary` (the Flow Summary, always full; its `### Next Steps` section holds the action items), `todos[]` (the owner's to-dos; empty in the sample, item shape unseen) |
| `get_meeting_participants_enriched` | `meeting_id` | Owner's own meetings only ("shared meeting IDs are unsupported"). Reply: `{ meeting_id, user: {name, email, domain}, participants: [{ name, origin, is_self, emails[], spoke, relationship (self\|colleague\|external\|unknown, by email domain), role (self\|organizer\|attendee\|speaker-only) }], mentioned_contacts[], note }` |

Wispr's own guidance in the tool descriptions: for a `shared=true` meeting, "attribute their
content and tasks to the people in them, never to the user, unless the user is named as the one
who said or committed to it".

## Consequences for the plan

Applied in phase 1 (`_shared/wispr.ts`):

- `READ_TOOLS` allowlist enforced in `mcpSession.callTool`.
- `WisprMeetingRef` carries `finalized`, `modifiedAt` and `shared`. `WisprMeeting` carries `todos`.
- `searchMeetings` sends `sort: 'start'` and `limit: 50` and follows `next_cursor` only while `has_more` is true.
- Participants: `is_self: true` is mapped to `self`.

For phase 2 (the sweep and extraction), refining decisions already made:

1. **Search window.** Search filters on *start*, but the rule is "meetings that **end** after connecting". The sweep searches from `connected_at − 4 h` (and `checked_through − 4 h` later) and then filters on `endedAt ≥ connected_at` in code.
2. **"Settled".** `finalized` is Wispr's own "notes are done" flag. Read a meeting once when `finalized === true`. Keep the "ended ≥ 20 min ago" rule only as a fallback when the flag is missing. This reads meetings sooner than the plan's fixed 20-minute wait and still reads each one once.
3. **Extraction input.** The input is `summary` (focusing on `### Next Steps`), plus `content` (owner's notes) and `todos`. The owner is identified by `is_self` / `user.name`.
4. **Meetings shared with the owner (`shared=true`)** — decided 2026-12-20 by the owner: read them, but import only items that name the owner as the one committing (nothing from them becomes waiting-for). Participants aren't available for them, so the owner's name comes from `user.name` of an own meeting's participants reply, stored as `wispr_connections.owner_name`; until it is known, a shared meeting's read fails and is retried (then the fallback task).
