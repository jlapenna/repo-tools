# Sweep scope

Shared by the optional lenses in [complexity-sweep](../SKILL.md). Read it once
at the start of a sweep; it decides which repositories and which revisions the
findings are about. Record the selected lenses, any explicit exclusions, and
whether the request authorizes analysis only or implementation. Preserve that
scope across audits and handoffs.

## Select the repositories

- Use the requested repositories. For "our active repos", resolve the set from
  the workspace, a maintained repository registry or the hosting account, and
  state the inclusion rule: recent default-branch commits and owned open work
  over a stated window. Thirty days is a starting assumption, not a retention
  policy.
- Deduplicate checkouts and linked worktrees by repository identity. A path
  whose `.git` is a file is a linked worktree, not another repository.
- Distinguish source checkouts from deployment checkouts and preserve their
  local state. Exclude archived, vendored and upstream trees unless requested;
  include maintained forks when their local work is in scope.
- Treat an inaccessible repository as unverified and disclose the gap.
- Carry every selected repository into the report, including those where
  nothing qualified, so "swept" has a verifiable scope.

## Establish freshness

- Record each repository's default branch and the exact revision inspected.
- For an explicitly requested PR, branch diff or local change, inspect that scope
  and record the base, head and any uncommitted inputs. Otherwise inspect the fetched default branch (`git show origin/<default>:<path>`,
  `git log origin/<default> -- <path>`), not the working tree. The default
  branch is not always `main`; resolve it rather than assuming it. Local checkouts are
  routinely days behind, and a cached tracking ref or `pushedAt` alone does not
  prove default-branch freshness. A hosting API or
  `git ls-remote --symref origin HEAD` establishes remote identity without
  moving a checkout.
- Honor explicit offline or local-snapshot instructions: inspect the supplied
  revision, label remote freshness unverified, and continue without fetching.

## Respect other work

- Read each repository's agent guide and owning development workflow before
  deciding anything; its delivery, verification and approval rules govern.
- Check open PRs, linked worktrees and live sessions for overlapping
  implementations before editing. Unrelated activity is not a reason to stop
  the sweep; a sibling session's branch, local edits and running services are
  never yours to change.
- Sibling sessions can merge overlapping changes mid-task. Re-fetch the base
  immediately before committing and rebase onto it; when the base renamed or
  restructured what you are editing, adopt the new shape rather than reverting
  it.
- Do every edit and Git mutation in a dedicated worktree through
  [worktree-hygiene](../../worktree-hygiene/SKILL.md), and remove it at task end.
