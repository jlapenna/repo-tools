---
name: worktree-hygiene
description: Safely create, use, and tear down git worktrees in a checkout that might be shared by other concurrent Claude/Codex sessions, background tasks, or dev-server processes. Use before any git-mutating command (branch, commit, push, checkout, stash, reset, merge) in a repo that could have concurrent sessions, when a project mandates worktrees for all git mutation, or when tearing one down after a PR merges.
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
found there: a primary checkout is never an editing surface. Edits the
incoming commits do not touch stay exactly where they are. Only what Git
reports as blocking the fast-forward is set aside (tracked edits in a
labelled stash, files in the way renamed in place). Never extend this to
feature worktrees.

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
repository-specific deployment-source rules:

1. Fetch the remote. Resolve the candidate to its repository top level, then
   verify it is the actual primary checkout (its `.git` is a directory, not a
   linked-worktree gitfile, and `git worktree list --porcelain` lists that
   top-level path). Identify the repository's base branch.
2. Confirm that verified primary checkout is currently on the base branch.
   If either identity or branch verification fails, stop: do not reset, switch,
   or otherwise mutate it. Linked feature worktrees retain the full protections
   in this skill.
3. Confirm the base branch holds no local commits the remote lacks:
   `git -C <primary-checkout> rev-list --count '@{upstream}..HEAD'` prints
   `0`. Confirm no Git operation is unfinished there either: `git status`
   reports no merge, cherry-pick, revert, rebase, bisect or `am` in
   progress, and `git ls-files --unmerged` prints nothing. Setting edits
   aside would discard that operation's state. In either case stop and
   report it; set nothing aside.
4. Fast-forward to the fetched upstream, regardless of whether other
   sessions currently have a cwd beneath the primary checkout. The flag makes
   Git refuse, instead of silently replacing, an ignored local file that an
   incoming commit now tracks:

   ```bash
   git -C <primary-checkout> merge --ff-only --no-overwrite-ignore '@{upstream}'
   ```

   Git carries uncommitted edits to files the incoming commits do not touch
   through the fast-forward. Leave them where they are: do not stash, reset
   or clean a primary checkout to make it tidy. They may be someone's live
   work, such as an OpenDesign project open in the app.
5. If Git refuses, it names the paths in the way. Set aside only what
   stands in the way of those paths, then repeat step 4:

   - **Local changes that would be overwritten** are tracked edits. First
     rename aside, as in the next bullet, anything on disk that is not a
     tracked edit but occupies a named path or one of its parent
     directories, because the stash restores the tracked version over it: a
     directory that replaced a tracked file, a file that replaced a tracked
     directory (Git names the files that were inside it; the file to rename
     is the one now standing at that parent path), and a file kept at a path
     whose deletion is staged (`git rm --cached`). A stash only matches
     paths in the index, so unstage a staged deletion with
     `git --literal-pathspecs reset -q -- <path>`; the stash still records
     the deletion. Then stash the named paths:

     ```bash
     git -C <primary-checkout> --literal-pathspecs stash push \
       -m "primary-sync <UTC time>: tracked edits set aside before fast-forward" -- <named paths>
     ```

   - **Untracked files that would be overwritten** are renamed in place.
     This also covers ignored files, and keeps a private file's mode and
     contents out of Git's object store:

     ```bash
     mv -n -- <path> <path>.primary-sync-<UTC time>
     ```

   Never use a broad `git clean` here, a stash without those paths, or a
   stash with `--all` or `--include-untracked`.
6. Verify the local base and its upstream resolve to the same commit.
7. Report each stash entry you created and each path you renamed. Stash
   entries are shared by all of the repository's worktrees, so whoever made
   the tracked edits recovers them where they belong: `git stash list`, then
   `git stash apply <entry>` in a feature worktree. Renamed files stay beside
   the incoming ones in the primary checkout.

If the verified primary checkout still cannot fast-forward (it is on another
branch, its base branch holds local commits the remote lacks, or a Git
operation is unfinished there), report that separate synchronization failure;
do not reset, rebase, abort or switch it. Never
present merged work as fully cleaned up without either completing this sync or
disclosing that blocker.

## Related commands

- `repo-audit-branches --help` audits and deletes the branches these worktrees
  point at, including squash-merged branches that plain ancestry misses.
