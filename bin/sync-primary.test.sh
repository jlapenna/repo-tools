#!/usr/bin/env bash
# Protected contract: repo-sync-primary always fast-forwards a primary checkout
# that is on its remote default branch, sets aside only what blocks the
# fast-forward, never discards or silently overwrites a local file, and
# leaves a checkout that is mid-operation, ahead or on another branch alone.
#
# Incident: a primary checkout sat seven commits behind for hours because
# another session's design drafts were in it, and every agent that synced it
# reported "remains behind". The first prose procedure that fixed this lost
# files in states review kept finding (a directory replacing a tracked file,
# a private file at a staged-deletion path, an unfinished cherry-pick, two
# sessions acting on one refusal, merge.autoStash). Each is a case below.
# Consumer: `pnpm test` in ci.yml.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
sync_bin=$here/sync-primary.sh

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

test_root=$(mktemp -d)
trap 'chmod -R u+rwX "$test_root" 2>/dev/null || true; rm -rf -- "$test_root"' EXIT
remote=$test_root/remote.git
publisher=$test_root/publisher
primary=$test_root/primary
linked=$test_root/linked
cd "$test_root"

git -c init.defaultBranch=main init --bare "$remote" >/dev/null
git -c init.defaultBranch=main init "$publisher" >/dev/null
git -C "$publisher" config user.name 'Sync Primary Fixture'
git -C "$publisher" config user.email 'fixture@example.invalid'
printf 'baseline\n' >"$publisher/file.txt"
git -C "$publisher" add file.txt
git -C "$publisher" commit -m baseline >/dev/null
git -C "$publisher" remote add origin "$remote"
git -C "$publisher" push -u origin main >/dev/null 2>&1
git --git-dir="$remote" symbolic-ref HEAD refs/heads/main

git clone "$remote" "$primary" >/dev/null 2>&1
git -C "$primary" config user.name 'Sync Primary Fixture'
git -C "$primary" config user.email 'fixture@example.invalid'
git -C "$primary" worktree add -b feature "$linked" >/dev/null 2>&1
linked_before=$(git -C "$linked" rev-parse HEAD)

# Runs the command and records its exit status without tripping errexit.
sync() {
  status=0
  output=$(bash "$sync_bin" "$@" 2>&1) || status=$?
}

advance_remote() {
  printf '%s\n' "$1" >>"$publisher/file.txt"
  git -C "$publisher" commit -am "$1" >/dev/null
  git -C "$publisher" push >/dev/null 2>&1
}

at_upstream() {
  [[ $(git -C "$primary" rev-parse HEAD) == $(git -C "$publisher" rev-parse HEAD) ]]
}

# Given a linked worktree, the command syncs that repository's primary
# checkout and leaves the linked worktree where it was.
advance_remote first
sync "$linked"
[[ $status -eq 0 ]] || fail "clean sync exited $status: $output"
at_upstream || fail 'clean primary checkout did not fast-forward'
grep -q "^UPDATED	$primary	" <<<"$output" || fail "clean sync did not report UPDATED for the primary: $output"
[[ $(git -C "$linked" rev-parse HEAD) == "$linked_before" ]] || fail 'linked worktree moved'
sync "$primary"
[[ $status -eq 0 ]] && grep -q '^CURRENT	' <<<"$output" || fail "up-to-date primary was not CURRENT: $output"

# A tracked edit on a file the incoming commit changes does not leave the
# primary behind: it goes into a labelled stash.
advance_remote second
printf 'local edit\n' >>"$primary/file.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "tracked edit left the primary behind: $output"
grep -q '^UPDATED	.*tracked edits in git stash' <<<"$output" || fail 'stash was not reported'
grep -q '^  stashed file.txt$' <<<"$output" || fail 'stashed path was not listed'
[[ -z $(git -C "$primary" status --porcelain=v1 --untracked-files=no) ]] || fail 'primary not clean after sync'
git -C "$primary" stash show -p 'stash@{0}' | grep -q '^+local edit$' || fail 'stash does not hold the edit'
git -C "$primary" stash drop --quiet

# The same holds with merge.autoStash on: Git must not move HEAD and then
# reapply the edit into a conflict.
git -C "$primary" config merge.autoStash true
advance_remote autostash
printf 'local edit\n' >>"$primary/file.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "autostash case left the primary behind: $output"
[[ -z $(git -C "$primary" ls-files --unmerged) ]] || fail 'autostash left unmerged paths'
[[ -z $(git -C "$primary" status --porcelain=v1 --untracked-files=no) ]] || fail 'autostash reapplied the edit'
[[ $(git -C "$primary" stash list | wc -l) -eq 1 ]] || fail 'autostash case did not keep exactly one stash'
git -C "$primary" stash drop --quiet
git -C "$primary" config --unset merge.autoStash

# Edits to files the incoming commit does not touch stay exactly where they
# are, staged or not: a live draft in the primary survives the fast-forward.
printf 'tracked\n' >"$publisher/other.txt"
printf 'tracked\n' >"$publisher/staged.txt"
git -C "$publisher" add other.txt staged.txt
git -C "$publisher" commit -m unrelated-files >/dev/null
git -C "$publisher" push >/dev/null 2>&1
sync "$primary"
printf 'draft\n' >>"$primary/other.txt"
printf 'staged draft\n' >>"$primary/staged.txt"
git -C "$primary" add staged.txt
advance_remote unrelated
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "unrelated edits left the primary behind: $output"
grep -q -e 'renamed' -e 'stash' <<<"$output" && fail "unrelated edits were set aside: $output"
[[ -z $(git -C "$primary" stash list) ]] || fail 'unrelated edits were stashed'
[[ $(git -C "$primary" status --porcelain=v1 --untracked-files=no | sort | tr '\n' '|') == ' M other.txt|M  staged.txt|' ]] ||
  fail 'unrelated edits did not stay in place'
git -C "$primary" restore --staged --worktree staged.txt

# Untracked files the incoming commit does not add stay in place.
advance_remote untracked-ok
printf 'scratch\n' >"$primary/notes.txt"
mkdir -p "$primary/scratch-dir" && printf 'x\n' >"$primary/scratch-dir/a.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "untracked files blocked the sync: $output"
grep -q -e 'renamed' -e 'stash' <<<"$output" && fail 'harmless untracked files were set aside'
[[ -f $primary/notes.txt && -f $primary/scratch-dir/a.txt ]] || fail 'untracked files were touched'

# Only what blocks is set aside. Files sitting where the incoming commit adds
# one are renamed in place: an untracked file, one in a subdirectory, an
# ignored private file (which keeps its mode and stays out of the object
# store) and one whose name is a glob. Tracked edits on files the commit
# changes are stashed. Whatever sits on such a path without being a tracked
# edit is renamed first, so the stash cannot overwrite it: a directory that
# replaced a tracked file, a file that replaced a tracked directory, and a
# private file kept where a deletion is staged. The draft in other.txt, which
# the commit does not touch, stays.
printf 'tracked\n' >"$publisher/doomed.txt"
printf 'tracked\n' >"$publisher/swapped"
mkdir -p "$publisher/was-dir/deep" && printf 'tracked\n' >"$publisher/was-dir/deep/leaf"
printf 'tracked\n' >"$publisher/uncached.cfg"
printf 'tracked\n' >"$publisher/Draft [1].md"
printf 'tracked\n' >"$publisher/Draft 1.md"
git -C "$publisher" add -A
git -C "$publisher" commit -m collide >/dev/null
git -C "$publisher" push >/dev/null 2>&1
sync "$primary"
printf 'incoming two\n' >"$publisher/added-two.txt"
mkdir -p "$publisher/scratch-dir" && printf 'incoming two\n' >"$publisher/scratch-dir/c.txt"
printf 'incoming two\n' >"$publisher/local.env"
printf 'incoming two\n' >"$publisher/config[dev].json"
for changed in file.txt doomed.txt swapped was-dir/deep/leaf uncached.cfg 'Draft [1].md'; do
  printf 'v2\n' >>"$publisher/$changed"
done
git -C "$publisher" add -A
git -C "$publisher" commit -m collide-two >/dev/null
git -C "$publisher" push >/dev/null 2>&1
printf 'mine\n' >"$primary/added-two.txt"
printf 'mine\n' >"$primary/scratch-dir/c.txt"
printf 'local.env\nkept.env\nignored-inside\nuncached.cfg\n' >>"$primary/.git/info/exclude"
printf 'secret\n' >"$primary/local.env" && chmod 600 "$primary/local.env"
printf 'kept\n' >"$primary/kept.env"
printf 'mine\n' >"$primary/config[dev].json"
printf 'other\n' >"$primary/configd.json"
printf 'staged\n' >>"$primary/file.txt"
git -C "$primary" add file.txt
rm "$primary/doomed.txt"
rm "$primary/swapped" && mkdir "$primary/swapped"
printf 'inside\n' >"$primary/swapped/untracked-inside"
printf 'inside\n' >"$primary/swapped/ignored-inside"
rm -r "$primary/was-dir" && printf 'now a file\n' >"$primary/was-dir"
git -C "$primary" rm --quiet --cached uncached.cfg
printf 'secret\n' >"$primary/uncached.cfg" && chmod 600 "$primary/uncached.cfg"
# A staged deletion whose name is a pathspec pattern, beside a staged edit on
# the file that pattern would also match.
git -C "$primary" rm --quiet --cached 'Draft [1].md'
rm "$primary/Draft [1].md"
printf 'neighbour draft\n' >>"$primary/Draft 1.md"
git -C "$primary" add 'Draft 1.md'
printf 'draft\n' >>"$primary/other.txt"

git -C "$primary" fetch --quiet # --dry-run never contacts the remote itself
sync --dry-run "$primary"
[[ $status -eq 0 ]] || fail "dry-run exited $status: $output"
grep -q '^PLANNED	.*rename 7 path(s) aside; stash 6 tracked path(s)' <<<"$output" ||
  fail "dry-run did not plan the set-aside: $output"
[[ $(cat "$primary/added-two.txt") == mine && -d $primary/swapped ]] || fail 'dry-run touched the checkout'
[[ -z $(git -C "$primary" stash list) ]] || fail 'dry-run stashed something'

sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "files in the way left the primary behind: $output"
grep -q '^UPDATED	.*renamed 7 path(s) to .*tracked edits in git stash' <<<"$output" ||
  fail "renames and stash were not reported: $output"
[[ $(grep -c '^  renamed ' <<<"$output") -eq 7 ]] || fail 'renamed paths were not listed'
for incoming in added-two.txt scratch-dir/c.txt local.env 'config[dev].json'; do
  [[ $(cat "$primary/$incoming") == 'incoming two' ]] || fail "incoming $incoming was not checked out"
  aside=("$primary/$incoming".primary-sync-*)
  [[ ${#aside[@]} -eq 1 && -f ${aside[0]} ]] || fail "$incoming was not renamed aside"
done
for changed in file.txt doomed.txt swapped was-dir/deep/leaf uncached.cfg 'Draft [1].md'; do
  cmp -s "$primary/$changed" "$publisher/$changed" || fail "incoming $changed was not checked out"
done
[[ $(cat "$primary"/added-two.txt.primary-sync-*) == mine ]] || fail 'renamed file lost its contents'
[[ $(cat "$primary"/local.env.primary-sync-*) == secret ]] || fail 'ignored local file lost its contents'
[[ $(stat -c %a "$primary"/local.env.primary-sync-*) == 600 ]] || fail 'ignored local file lost its mode'
[[ $(cat "$primary"/swapped.primary-sync-*/untracked-inside) == inside &&
  $(cat "$primary"/swapped.primary-sync-*/ignored-inside) == inside ]] ||
  fail 'files inside the replacing directory were lost'
[[ $(cat "$primary"/was-dir.primary-sync-*) == 'now a file' ]] || fail 'file that replaced a tracked directory was lost'
[[ $(cat "$primary"/uncached.cfg.primary-sync-*) == secret &&
  $(stat -c %a "$primary"/uncached.cfg.primary-sync-*) == 600 ]] ||
  fail 'private file at a staged-deletion path lost its contents or mode'
[[ -f $primary/notes.txt && -f $primary/scratch-dir/a.txt ]] || fail 'unrelated untracked files were touched'
[[ $(cat "$primary/kept.env") == kept && $(cat "$primary/configd.json") == other ]] ||
  fail 'an unrelated ignored or glob-matched file was touched'
[[ $(git -C "$primary" diff --name-only -z | tr '\0' '|') == 'other.txt|' &&
  $(git -C "$primary" diff --cached --name-only -z | tr '\0' '|') == 'Draft 1.md|' ]] ||
  fail "only the two untouched drafts should remain, one still staged: $(git -C "$primary" status --short --untracked-files=no)"
[[ $(git -C "$primary" stash list | wc -l) -eq 1 ]] || fail 'expected exactly one stash entry'
git -C "$primary" cat-file --batch-all-objects --batch-check='%(objectname)' |
  while read -r object; do
    [[ $(git -C "$primary" cat-file -p "$object" 2>/dev/null | head -c 7) != secret ]] ||
      fail 'ignored private file was written to the object store'
  done
git -C "$primary" stash drop --quiet
git -C "$primary" restore --staged --worktree other.txt 'Draft 1.md'

# Two sessions syncing at once: the lock makes the second one wait, so it
# sees an up-to-date checkout instead of acting on the first one's refusal
# and renaming the file the update just tracked.
printf 'incoming three\n' >"$publisher/raced.txt"
git -C "$publisher" add raced.txt
git -C "$publisher" commit -m raced >/dev/null
git -C "$publisher" push >/dev/null 2>&1
printf 'mine\n' >"$primary/raced.txt"
bash "$sync_bin" "$primary" >"$test_root/race-a.out" 2>&1 &
pid_a=$!
bash "$sync_bin" "$primary" >"$test_root/race-b.out" 2>&1 &
pid_b=$!
wait "$pid_a" || fail "first concurrent sync failed: $(cat "$test_root/race-a.out")"
wait "$pid_b" || fail "second concurrent sync failed: $(cat "$test_root/race-b.out")"
at_upstream || fail 'concurrent syncs left the primary behind'
[[ $(cat "$primary/raced.txt") == 'incoming three' ]] || fail 'concurrent sync removed the newly tracked file'
raced=("$primary"/raced.txt.primary-sync-*)
[[ ${#raced[@]} -eq 1 && $(cat "${raced[0]}") == mine ]] || fail 'concurrent syncs did not keep exactly one renamed copy'
[[ $(cat "$test_root/race-a.out" "$test_root/race-b.out" | grep -c '^UPDATED	') -eq 1 &&
  $(cat "$test_root/race-a.out" "$test_root/race-b.out" | grep -c '^CURRENT	') -eq 1 ]] ||
  fail 'concurrent syncs should report one UPDATED and one CURRENT'

# An unfinished Git operation is left alone: with a cherry-pick stopped on a
# conflict and its resolution staged, nothing is stashed or renamed, HEAD
# stays, and the cherry-pick can still be continued.
advance_remote before-operation
sync "$primary"
git -C "$primary" branch pick-source 'HEAD~1'
git -C "$primary" switch --quiet pick-source
printf 'conflicting\n' >"$primary/file.txt"
git -C "$primary" commit -am conflicting >/dev/null
git -C "$primary" switch --quiet main
advance_remote operation
operation_head=$(git -C "$primary" rev-parse HEAD)
git -C "$primary" cherry-pick pick-source >/dev/null 2>&1 && fail 'fixture cherry-pick did not conflict'
printf 'resolved\n' >"$primary/file.txt"
git -C "$primary" add file.txt
sync "$primary"
[[ $status -eq 3 ]] || fail "unfinished cherry-pick should exit 3, got $status: $output"
grep -q '^SKIPPED	.*unfinished Git operation (CHERRY_PICK_HEAD)' <<<"$output" || fail 'unfinished cherry-pick was not reported'
[[ $(git -C "$primary" rev-parse HEAD) == "$operation_head" ]] || fail 'checkout moved during a cherry-pick'
[[ -z $(git -C "$primary" stash list) ]] || fail 'cherry-pick resolution was stashed'
[[ $(cat "$primary/file.txt") == resolved ]] || fail 'cherry-pick resolution was touched'
git -C "$primary" -c core.editor=true cherry-pick --continue >/dev/null 2>&1 || fail 'cherry-pick could no longer be continued'

# Local commits on the base branch are never merged, rebased or overwritten.
ahead_head=$(git -C "$primary" rev-parse HEAD)
sync "$primary"
[[ $status -eq 3 ]] && grep -q 'local commits on main: ahead 1, behind 1 (diverged)' <<<"$output" ||
  fail "diverged primary was not skipped: $status $output"
[[ $(git -C "$primary" rev-parse HEAD) == "$ahead_head" ]] || fail 'diverged primary moved'
git -C "$primary" reset --quiet --hard 'HEAD~1'
git -C "$primary" branch --quiet -D pick-source

# A primary on another branch is left there.
git -C "$primary" switch --quiet -c local-feature
git -C "$primary" push -u origin local-feature >/dev/null 2>&1
feature_head=$(git -C "$primary" rev-parse HEAD)
sync "$primary"
[[ $status -eq 3 ]] && grep -q 'current branch is not origin default (main)' <<<"$output" ||
  fail "non-default branch was not skipped: $status $output"
[[ $(git -C "$primary" rev-parse HEAD) == "$feature_head" ]] || fail 'non-default branch moved'
git -C "$primary" switch --quiet main
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "primary did not fast-forward once it was back on main: $output"

echo 'repo-sync-primary contract passed'
