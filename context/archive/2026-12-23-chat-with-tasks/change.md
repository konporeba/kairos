---
change_id: chat-with-tasks
title: Chat with tasks
status: archived
created: 2026-12-23
updated: 2026-12-23
archived_at: 2026-12-23T09:31:08Z
---

## Notes

Roadmap S-17 (FR-010, FR-038): the owner chats with their tasks in the app, asking questions and requesting changes to one task or a group, also from inside a task with its research results in context. Chat changes go through S-18's logged, undoable write path (`public.apply_agent_changes`) under "Kairos chat"; ambiguous references trigger a question, not a guess. Prerequisites S-04 (archived) and S-18 (implemented, on main).
