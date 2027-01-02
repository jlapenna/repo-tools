---
name: worktree-hygiene
description: Safely create, use, and tear down git worktrees in a checkout that might be shared by other concurrent Claude/Codex sessions, background tasks, or dev-server processes. Use before any git-mutating command (branch, commit, push, checkout, stash, reset, merge) in a repo that could have concurrent sessions, when a project mandates worktrees for all git mutation, or when tearing one down after a PR merges, and in a runner-supplied disposable checkout (REPO_DISPOSABLE_CHECKOUT set) before following a repository's worktree rules.
---

# Worktree Hygiene

Apply the user's task constraints first, including requests to work from local
source without fetching. The rules below govern normal repository
implementation.

## Why this exists

A single primary checkout is not automatically safe just because it's "your"
directory. If more than one Claude Code / Codex session (or a leftover
background task, or a dev server) can point its cwd at the same checkout,
any git-mutating command run there — `checkout`, `stash`, `reset`, `commit`,
`gh pr merge` — can silently destroy or scramble another session's
uncommitted work: a concurrent `checkout` can move HEAD mid-edit and sweep
the edits into a stash nobody asked for. `gh pr merge --delete-branch` has the
same race, because it runs a local `git checkout` after deleting the branch.

Isolate any git-mutating work in its own worktree first (`EnterWorktree` in
Claude Code, or `git worktree add <path> origin/main -b <branch>` otherwise).
Do this even if the checkout looks clean right now — a concurrent session can start
mutating it moments later, and "it was clean when I checked" is not a
guarantee. Only read-only inspection (`status`/`diff`/`log`) is safe
directly in a primary/shared checkout.

**Primary synchronization always happens.** A verified primary checkout on
its base branch fast-forwards to the remote base whenever it is behind. Other
sessions having that cwd do not block it, and neither do uncommitted edits
found there: a primary checkout is never an editing surface. Run
`repo-sync-primary` for it (see "Syncing the primary checkout" below). It
moves HEAD, the index and every file nobody touched, and leaves each local
file exactly where it is. Never extend this to feature worktrees.

## Disposable runner checkouts

A runner that gives an agent a throwaway clone, discarded when the run ends,
names it by setting `REPO_DISPOSABLE_CHECKOUT` to that clone's path. This is a
generic contract: any runner may set it, and nothing else marks a checkout
disposable. Only that one checkout, with a
worktree it required, is exempt from the shared-checkout rules in
this skill; every other repository or checkout in the same environment,
including ones the agent clones itself, follows them unchanged.

When your checkout's top level (`git rev-parse --show-toplevel`) resolves to
the path in `REPO_DISPOSABLE_CHECKOUT`:

- Work on the branch the task names (an existing pull request head, for
  example). For new work, create the branch in place
  (`git switch -c <branch> origin/<base>`). Do not make a second clone.
- Add a linked worktree only when the repository requires one in a disposable
  checkout: its instructions name that case, or its setup script or a hook
  refuses the clone. Then create one from this clone before you edit or install
  anything, and do all the work there.
- Run the repository's setup step only when the build, tests or hooks you need
  depend on it.
- Skip primary synchronization, the concurrent-session scan, worktree removal and
  pruning, and creation-age retirement for that checkout and for a worktree made
  from it; the runner discards both.

`repo-require-worktree` accepts commits and pushes from that checkout on a
feature branch, and still refuses `main`. A repository's general instruction to
work in a worktree, one that does not mention disposable checkouts, is satisfied
by this checkout. When the variable is unset or
names a different path, every rule below applies.

## Detecting concurrent sessions: don't trust tmux panes alone

`tmux list-panes -a` only enumerates *current* panes. Closing a pane does
not reliably kill the process tree under it — `bash` (and its `claude` or
`codex` child) can survive the pane's teardown as an orphan, still holding
the old cwd, invisible to tmux. The authoritative check is a `/proc` scan:

```bash
repo-scan-live-processes <repo-or-worktree-path>
```

Any other session or unexplained live process under a candidate feature
worktree is an ownership conflict: retain it and choose another worktree.
A scan with no other sessions does not waive the primary-checkout isolation
rule above. Re-run the scan before mutation or cleanup; ownership can change.

## Worktree names can collide

A descriptive worktree/branch name is often the obvious slug of the task at
hand — which means two independent sessions can pick the *exact same name*
for the *exact same request* ("make admin pages mobile friendly" ->
`admin-mobile-friendly` twice). A tool reporting "created" a worktree is not
proof of exclusive ownership. After entering any worktree — freshly created
or not — run `git status` / `git log` and the `/proc` scan above before
editing anything. If it's already occupied, back out (`ExitWorktree action:
"keep"` — never `"remove"`, it isn't yours to delete) and pick a less
obvious name (suffix with the specific sub-fix, not just the parent task).

## Setting up a fresh worktree

A new worktree is a bare checkout — it doesn't inherit anything the primary
checkout built up over time (installed dependencies, generated env files,
warm build caches, regenerated git-hook stubs). If the project has any
non-trivial setup step beyond `git clone` (a bootstrap/setup script, a
package install, a hook-generation step), re-run it in the new worktree
before trusting builds/tests/hooks there — don't assume a worktree is
equivalent to the primary checkout just because the source files are
identical. If `tools/setup-worktree.sh` exists, run it from the new
worktree root (it is idempotent and refuses to run in the primary
checkout); otherwise fall back to the project's documented setup step
(docs/skills). This skill only covers the git/process mechanics that are
the same regardless of language or stack.

If a code-graph index keyed by path (for example `/codebase-memory-mcp
index_repository repo_path=<worktree-path>`) will be used for discovery, index
the new worktree first; ordinary file search needs no indexing.

## Tearing a worktree down safely

Use the shared evidence checker rather than reconstructing merge proof in shell.
From outside the target worktree:

```bash
repo-prune-merged-worktrees --repo <primary> --base origin/main <worktree>
repo-prune-merged-worktrees --repo <primary> --base origin/main --delete <worktree>
```

The report is TSV: verdict, path, branch, reason. The command combines paginated
open-PR ownership, exact merged-head/ancestor evidence, cleanliness, and live
process checks. Apply rechecks ownership and HEAD, delegates removal to
`repo-safe-remove-worktree`, and compare-and-deletes only the audited local
branch tip. Missing GitHub evidence is KEEP, not permission. A rejected or
missing `gh` credential (`unverified:gh-auth-failed`, exit 77) is a host defect
to report and repair with `gh auth status`, never a verdict to accept. No fetch is implicit;
refresh the base only when the user's task permits it.

`repo-prune-merged-worktrees` uses the same evidence/removal engine as
`repo-sweep-worktrees`, with a nonzero result when a requested single-target
removal is refused. Locked worktrees are retained. Use `--session-only` when
the requested sweep covers only `.claude/worktrees` and `.codex/worktrees`.
Repositories with associated cache or container ownership must pass their
documented `--remove-hook` adapter in both audit and apply commands. The hook
holds consumer resource locks, calls the supplied safe remover, and cleans up
its own resources after successful removal; it never runs during an audit.

Name the worktree for task-scoped cleanup. Omitting it audits every linked worktree;
a repository-wide `--delete` requires that broader cleanup scope. A dry run never
removes anything. Stop task-owned background watchers before cleanup, and do not
kill another session to turn KEEP into SAFE.

Every agent must remove its own completed task checkout before reporting
completion. Record its absolute path, owning primary and branch; stop its own
watchers/servers; move the cleanup command outside the checkout; run the guarded
remover; and verify both directory and Git registration are gone. With exec
tools, set an outside working directory on **every** cleanup call: an earlier
shell's `cd` does not persist. A caller still inside its checkout must fix that
condition; it is not a reason to leave a completed checkout behind. Foreign
sessions and detached task processes remain protected until their owner stops
them. Keep exact blockers and retained paths in the completion record.

The guard's dry-run verdict and its removal output are the cleanup receipt;
keep them in the completion record. An absent path alone is not a receipt.
Never substitute `git worktree remove --force`, `git branch -D`, or
`--force-anyway` for a guard; report its exact refusal and path instead. A
squash-merged branch fails `git branch -d` because its tip is not an ancestor
of the base; `repo-audit-branches --delete` removes it on
`landed:merged-pr-head` evidence.

Standalone local/remote branches use `repo-audit-branches`; its `--delete`
and `--delete-remote` flags are independent. After safe worktree teardown, use
`repo-audit-branches --base origin/main --fetch --branch <merged-head> --delete-remote`
from the primary checkout to finish only that task's remote cleanup. Capture
the merged PR's head branch name before removing its worktree. Omit `--branch`
only when repository-wide branch cleanup is authorized. Named deletion returns
nonzero for a retained branch; an already absent remote succeeds only after a
successful live lookup. Remote removal binds the push to the
audited SHA and runs hooks. A closed PR or gone upstream is not proof that
unmerged work may be discarded. The checker has two opt-in exceptions: a
branch that never had a PR (nor did its upstream name) is abandoned once its
tip is older than `--no-pr-days N`, and with `--closed-pr-heads` a branch
whose tip is exactly a closed PR's head is deleted, since GitHub keeps that
head and can restore the branch from the PR. A branch pushed to after its PR
closed is kept.

Explicit abandonment of your own unmerged work is a separate user-authorized
operation, not "merged" cleanup. Inspect its exact content and scope, then use
`repo-safe-remove-worktree <path> --dry-run` before removal. Never override a dirty,
locked, occupied, or partially removed worktree merely to finish a checklist.
Preserve disputed work and report the specific blocker.

For authorized disk cleanup, unmerged work may be parked rather than discarded:

```bash
repo-prune-merged-worktrees --repo <primary> --park-unmerged --idle-hours 36 <worktree>
repo-prune-merged-worktrees --repo <primary> --park-unmerged --idle-hours 36 --delete <worktree>
```

Use the user's specified inactivity window. Parking preserves the branch, a
protected exact-commit ref, and a verified private archive of non-cache files;
only ignored dependency/cache directories are omitted. It never calls unmerged
work "landed." File/directory writes and checkout/ref activity count as touches,
not reads. Recent, dirty, live, locked, nested, open-PR-owned, and unverifiable
checkouts stay. Pass the consumer's documented resource adapter in audit and
apply just as for merged removal. Do not bypass a refusal.

Never archive landed work. In every parking or retirement mode, a checkout
whose exact head is verified landed is removed outright and its leftover
uncommitted files are discarded; archives exist only for unlanded work.

The report supplies `repo-restore-worktree <archive-directory>`, also saved
beside the private manifest. Reinstall dependencies through the repository's
setup command after restoration. Do not share archives: ignored local inputs
may contain credentials. Archive disposal is separate from checkout cleanup.

If the owner authorizes retirement by inactivity regardless of PR status, use
`--park-inactive --idle-hours 36` instead of `--park-unmerged`, restricted to
the authorized paths. It needs a positive window and Linux process evidence,
preserves every branch and exact commit, and archives non-cache local files
of unlanded work. It reads GitHub only to prove landing and does not require a
merge. An open PR
alone does not retain a checkout in this explicitly selected mode; recent
writes, live processes, locks, dirty/nested trees, and consumer resource
refusals still do. Retiring the local checkout does not abandon or finish its
implementation issue.

Resource adapters must invoke the supplied remover while holding their lock.
For parking, that remover also compares the archive to the current local files
inside the locked transaction. A resource refusal discards its prepared
snapshot and ref only while the original checkout remains intact; partial
removal failures retain recovery evidence.

## Standing creation-age retention

When an owner has granted a creation-age window for retiring linked checkouts,
read [creation-age retention](references/creation-age-retention.md) before
retiring any checkout under that grant.

## Syncing the primary checkout after a merge

Treat syncing the primary checkout to the latest remote base as the final
required step of merged work. A clean worktree teardown is not complete while
the primary checkout is silently behind the branch that just received the
merge.

The primary checkout always fast-forwards. It is the clean source anchor every
session reads and bases its worktrees on, and nothing should have edited it,
so neither another session's cwd nor uncommitted changes found there justify
leaving it behind. Respect explicit user limits on fetching and
repository-specific deployment-source rules.

Run the shared command from outside the checkout, naming the primary checkout
or any worktree of the same repository:

```bash
repo-sync-primary <primary-checkout>
```

It fetches, fast-forwards and verifies under a per-repository lock, so two
sessions cannot act on the same refusal. Do not reproduce it by hand with
`git stash`, `git reset`, `git clean` or `git pull` in a primary checkout:
hand-run versions lost files in the states its test now covers.
`repo-sync-primary --dry-run <primary-checkout>` prints the plan without
contacting the remote or changing anything.

Before syncing, run `repo-sync-primary --version`. It must print
`repo-sync-primary 4.23.1` or a later release: an older one restores a file
that was deleted in the primary, follows a base branch that tracks a remote
other than `origin`, or rejects the option. When the command is missing,
older or rejects `--version`, leave the primary as it is, read from
`origin/<base>` with `git show`, and report that repo-tools needs updating
on that account. This is the only place that release is written; other
guidance links here instead of repeating it.

It never overwrites, deletes or takes away a file that has local changes:

- **Edits unrelated to the incoming commits stay exactly where they are**,
  staged or not, and are not mentioned. They may be someone's live work,
  such as an OpenDesign project open in the app.
- **A local file or directory that stands where an incoming commit changes
  or adds a path also stays as it is.** The command sets only that path's
  index entry to the incoming version, so Git writes nothing there and a
  save made at any moment survives. The incoming version of that one path
  is therefore not checked out: `git status` shows the local version as a
  modification against the new HEAD, and `git diff` shows how it differs. A
  file that was ignored before stays hidden from `git status` and `git add`.
- **A file with local changes that an incoming commit deletes** stays,
  untracked.
- **A tracked file deleted locally that an incoming commit changes** stays
  deleted, and is listed as `kept`.
- **A staged version that differs from the file on disk** exists only in the
  index, so it is saved, with its mode, as a commit under
  `refs/primary-sync/`.

The protection covers every file that differs from the checkout's commit
when the sync begins, and saves to those files while it runs. A file with no
local changes is replaced by Git's own checkout. A save written into that
file in the same moment is kept under `.git/primary-sync/` and reported as
`moved`; a save that replaces the file in that moment, as most editors do,
is lost, as in any `git pull`. Nobody edits in a primary checkout.

Read its first line, `STATUS<TAB>primary path<TAB>detail`:

- `UPDATED` or `CURRENT`: HEAD and the index are at the remote base. Report
  every indented `kept`, `saved` and `moved` line it printed: each `kept`
  path still holds a local version in place of the update's. Recover a
  saved staged version in a feature worktree with
  `git restore --source=<ref> -- <path>`. Do not `git restore` a kept path
  in the primary checkout unless its local version is known to be unwanted.
- `SKIPPED` (exit 3): the primary stays behind by rule, because it is not on
  `origin`'s default branch, holds local commits on it, or is in the middle
  of a merge, cherry-pick, revert, rebase, bisect or `am`. Report the detail;
  do not reset, rebase, abort or switch it.
- `FAILED` (exit 1): nothing changed. Report the detail as a separate
  synchronization failure.

The files in a primary are not proof of what the base branch holds, even
right after `UPDATED` or `CURRENT`: the sync keeps local versions, and a kept
file can be invisible to `git status`. For source you will rely on, read the
commit (`git show origin/<base>:<path>`, `git grep <pattern> origin/<base>`)
or work in a fresh worktree.

Never present merged work as fully cleaned up without either completing this
sync or disclosing why the primary remains behind.

## Related commands

- `repo-audit-branches --help` audits and deletes the branches these worktrees
  point at, including squash-merged branches that plain ancestry misses.
