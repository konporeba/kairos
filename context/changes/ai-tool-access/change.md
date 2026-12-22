---
change_id: ai-tool-access
title: AI tool access
status: implementing
created: 2026-12-22
updated: 2026-12-22
---

## Notes

Roadmap S-18 (FR-008): the owner's own AI tools (Claude Code, claude.ai, the Claude iPhone app, other MCP clients) read, create, update, complete, delete and plan tasks on the owner's behalf through a remote MCP server (`kairos-mcp` edge function) behind Supabase Auth's OAuth 2.1 server. Agent writes count as the owner's edits and are logged in `ai_changes` (tool name, one batch per call) so each field or a whole call can be undone. Prerequisite S-04 (AI change log, undo) is archived.
