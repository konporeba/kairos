# Golden set: meeting action items (S-12)

Checks how well `supabase/functions/meeting-notes/extract.ts` reads action items, against the
live model, before shipping and after any prompt change. Manual only; it never runs in CI.

```sh
ANTHROPIC_API_KEY=… npm run eval:meetings
```

It prints, per case, whether each expected item was found with the right owner class
(`me` / `other` / `unclear`), person and due date, plus extra items the model added, and a
total: "Every owner class right: X of N cases". Ship when that is at least 9 of 10 and the
owner accepts the misses.

## Cases

- `*.json` here: synthetic examples only (committed). `example.json` shows the format.
- `private/*.json`: about 10 real meetings, anonymised (people renamed, no client names, no
  links). `private/` is gitignored: real meeting content never enters the repository.

```json
{
  "input": {
    "title": "Weekly sync",
    "meetingDate": "2026-12-18",
    "attendees": [{ "name": "Tom Nowak", "relationship": "colleague" }],
    "summary": "### Next Steps\n- I'll send the agenda tomorrow.",
    "notes": "",
    "shared": false,
    "ownerName": "Owner Example"
  },
  "expected": [{ "title_contains": "agenda", "owner": "me", "dueDate": "2026-12-19" }]
}
```

`title_contains` matches the extracted title or quote (any case). `person` and `dueDate` are
optional; leave them out to skip that check. Copy a real meeting's summary and notes from
Wispr Flow, rename the people, and write down what you expect before running.
