## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`9GotStory/notion-notify`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

## Engineering workflow

Follow the Matt Pocock skill sequence for feature work (skip earlier stages only when the spec or tickets already exist):

1. `/grill-with-docs` — resolve requirements into a shared understanding; update `GLOSSARY.md` and `docs/adr/` inline.
2. `/to-spec` — synthesize the agreed design into a spec on GitHub Issues.
3. `/to-tickets` — break the spec into tracer-bullet sub-issues with blocking edges.
4. `/implement` — build a ticket using `/tdd`, run tests, finish with `/code-review`, and commit on the branch.
5. `/pr` — write the PR body when ready for review.

Other standalone skills: `/triage` (triage GitHub issues), `/diagnosing-bugs` (root-cause hard bugs), `/wayfinder` (multi-session discovery).
