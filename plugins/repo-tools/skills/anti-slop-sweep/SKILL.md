---
name: anti-slop-sweep
description: Review a branch diff or selected code for redundant commentary, defensive scaffolding, type escapes and needless nesting. Use for an anti-slop sweep or deslop pass, independently or as a complexity-sweep lens.
---

# Anti-slop sweep

Start with the requested diff or paths. For a PR use its actual base and head.
For an uncommitted change include staged, unstaged and relevant new files. In
a repository-wide complexity sweep use the parent sweep’s selected revision
and scope, even when the default branch has no local changes.

Compare each candidate with its callers and the nearest comparable code.
Use the review patterns from [Cursor’s deslop skill](https://github.com/cursor/plugins/blob/main/cursor-team-kit/skills/deslop/SKILL.md).
A finding needs a concrete maintenance cost and a smaller equivalent change.
Authorship is irrelevant.

| Candidate | Evidence that changes the decision |
| --- | --- |
| Commentary that paraphrases the next line | Read the comment without the code. Keep rationale about a constraint, ordering requirement or workaround that a reader could not infer. |
| Repeated validation or a catch block | Trace every entry path and the failure contract. Preserve validation at trust boundaries, resource cleanup, retries and error translation callers depend on. |
| A cast or suppression that hides a type mismatch | Identify the real producer type. Verify the narrower representation with the type checker and account for external or persisted data. |
| Nested branches or a pass-through wrapper | Show the equivalent control flow. Check side effects, evaluation order and cleanup on early return. |

For review, report each finding with its location, the evidence and the proposed
edit. An empty findings list is a valid outcome. When cleanup is requested,
apply only supported changes and run the tests or type checks that exercise
the affected paths. Keep unresolved behavior changes separate. When called as
a lens, return findings to the parent sweep for ranking and deduplication.
