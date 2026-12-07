#!/usr/bin/env bash
# Protected contract: repo-sync-primary always fast-forwards a primary checkout
# that is on its remote default branch, sets aside only what blocks the
# fast-forward by renaming it in place, never discards or silently overwrites
# a local file, and leaves a checkout that is mid-operation, ahead or on
# another branch alone.
#
# Incident: a primary checkout sat seven commits behind for hours because
# another session's design drafts were in it, and every agent that synced it
# reported "remains behind". The first prose procedure that fixed this lost
# files in states review kept finding (a directory replacing a tracked file,
# a private file at a staged-deletion path, an unfinished cherry-pick, two
# sessions acting on one refusal, merge.autoStash, a save landing while a
# stash was being taken). Each is a case below.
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
# primary behind: the edited file is renamed in place and the incoming
# version checked out beside it. The renamed copy is ignored, so a later
# "git add -A" cannot commit it.
advance_remote second
printf 'local edit\n' >>"$primary/file.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "tracked edit left the primary behind: $output"
grep -q '^UPDATED	.*renamed 1 path(s) to \*\.primary-sync-' <<<"$output" || fail "rename was not reported: $output"
grep -q '^  renamed file.txt -> file.txt.primary-sync-' <<<"$output" || fail 'renamed path was not listed'
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'incoming file.txt was not checked out'
[[ -z $(git -C "$primary" status --porcelain=v1) ]] || fail 'primary not clean after sync'
[[ -z $(git -C "$primary" add -A --dry-run) ]] || fail 'a set-aside file is not ignored'
[[ $(tail -n 1 "$primary"/file.txt.primary-sync-*) == 'local edit' ]] || fail 'renamed file does not hold the edit'
[[ -z $(git -C "$primary" stash list) ]] || fail 'something was stashed'
rm "$primary"/file.txt.primary-sync-*

# The same holds with merge.autoStash on: Git must not move HEAD and then
# reapply the edit into a conflict.
git -C "$primary" config merge.autoStash true
advance_remote autostash
printf 'local edit\n' >>"$primary/file.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "autostash case left the primary behind: $output"
[[ -z $(git -C "$primary" ls-files --unmerged) ]] || fail 'autostash left unmerged paths'
[[ -z $(git -C "$primary" status --porcelain=v1 --untracked-files=no) ]] || fail 'autostash reapplied the edit'
[[ -z $(git -C "$primary" stash list) ]] || fail 'autostash left a stash entry'
[[ $(tail -n 1 "$primary"/file.txt.primary-sync-*) == 'local edit' ]] || fail 'autostash case lost the edit'
rm "$primary"/file.txt.primary-sync-*
git -C "$primary" config --unset merge.autoStash

# A save that lands on a blocking file just after it was renamed is not
# overwritten: Git refuses, and the next pass renames that save aside too.
# The shim stands in for an editor saving at that moment.
mkdir "$test_root/shim"
cat >"$test_root/shim/mv" <<SHIM
#!/usr/bin/env bash
$(command -v mv) "\$@" || exit
if [[ -e $test_root/save-late ]]; then
  rm "$test_root/save-late"
  printf 'late save\n' >"$primary/file.txt"
fi
SHIM
chmod +x "$test_root/shim/mv"
advance_remote late-save
printf 'draft A\n' >>"$primary/file.txt"
: >"$test_root/save-late"
status=0
output=$(PATH="$test_root/shim:$PATH" bash "$sync_bin" "$primary" 2>&1) || status=$?
[[ $status -eq 0 ]] && at_upstream || fail "late save left the primary behind: $status $output"
[[ ! -e $test_root/save-late ]] || fail 'late-save fixture did not fire'
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'incoming file.txt was not checked out after a late save'
late=("$primary"/file.txt.primary-sync-*)
[[ ${#late[@]} -eq 2 ]] || fail "expected the draft and the late save side by side: $output"
[[ $(cat "${late[@]}" | grep -c -e '^draft A$' -e '^late save$') -eq 2 ]] || fail 'the draft or the late save was lost'
rm "${late[@]}"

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

# Only what blocks is set aside, always by renaming it in place. Files
# sitting where the incoming commit adds one: an untracked file, one in a
# subdirectory, an ignored private file (which keeps its mode and stays out
# of the object store) and one whose name is a glob. Whatever sits on a
# tracked path the commit changes: an edited file, a directory that replaced
# the file, a file that replaced a tracked directory, and a private file
# kept where a deletion is staged. A staged version that differs from the
# file on disk exists only in the index, so it is written out beside the
# file. The drafts the commit does not touch stay, one of them still staged.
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
printf 'unstaged on top\n' >>"$primary/file.txt"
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
grep -q '^PLANNED	.*rename 8 path(s) aside$' <<<"$output" ||
  fail "dry-run did not plan the set-aside: $output"
[[ $(grep -c '^  would rename ' <<<"$output") -eq 8 ]] || fail 'dry-run did not list the renames'
grep -q '^  would keep the staged version of file.txt beside it$' <<<"$output" || fail 'dry-run did not plan the staged copy'
[[ $(grep -c '^  would restore ' <<<"$output") -eq 2 ]] || fail 'dry-run did not list the two locally deleted files'
[[ $(cat "$primary/added-two.txt") == mine && -d $primary/swapped ]] || fail 'dry-run touched the checkout'
[[ -z $(git -C "$primary" stash list) ]] || fail 'dry-run stashed something'

sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "files in the way left the primary behind: $output"
grep -q '^UPDATED	.*renamed 8 path(s) to \*\.primary-sync-' <<<"$output" ||
  fail "renames were not reported: $output"
[[ $(grep -c '^  renamed ' <<<"$output") -eq 8 ]] || fail 'renamed paths were not listed'
[[ $(grep -c '^  restored ' <<<"$output") -eq 2 ]] || fail 'locally deleted files were not listed'
edited=("$primary"/file.txt.primary-sync-*)
[[ ${#edited[@]} -eq 2 ]] || fail "expected the edited file and its staged version: $output"
[[ $(tail -n 1 "${edited[0]}") == 'unstaged on top' ]] || fail 'edited file lost its unstaged lines'
[[ ${edited[1]} == *.staged && $(tail -n 1 "${edited[1]}") == staged ]] || fail 'staged-only version was lost'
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
[[ -z $(git -C "$primary" stash list) ]] || fail 'something was stashed'
[[ -z $(git -C "$primary" status --porcelain=v1 | grep primary-sync) ]] || fail 'a set-aside path is not ignored'
git -C "$primary" cat-file --batch-all-objects --batch-check='%(objectname)' |
  while read -r object; do
    [[ $(git -C "$primary" cat-file -p "$object" 2>/dev/null | head -c 7) != secret ]] ||
      fail 'ignored private file was written to the object store'
  done
git -C "$primary" restore --staged --worktree other.txt 'Draft 1.md'
rm "${edited[@]}"

# A staged edit whose file on disk was put back to match HEAD still blocks.
# The file stays; the staged version, which exists only in the index, is
# written out beside it.
printf 'staged only\n' >>"$primary/file.txt"
git -C "$primary" add file.txt
git -C "$primary" restore --worktree --source=HEAD file.txt
advance_remote staged-only
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "staged-only edit left the primary behind: $status $output"
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'incoming file.txt was not checked out over a staged-only edit'
kept=("$primary"/file.txt.primary-sync-*)
[[ ${#kept[@]} -eq 1 && ${kept[0]} == *.staged && $(tail -n 1 "${kept[0]}") == 'staged only' ]] ||
  fail "staged-only version was not kept: $output"
rm "${kept[0]}"

# The update replaces a tracked directory with a file. Untracked and ignored
# files inside it move aside with the directory instead of blocking.
mkdir "$publisher/gone-dir" && printf 'tracked\n' >"$publisher/gone-dir/old"
git -C "$publisher" add gone-dir
git -C "$publisher" commit -m dir >/dev/null
git -C "$publisher" push >/dev/null 2>&1
sync "$primary"
git -C "$publisher" rm -r --quiet gone-dir
printf 'now a file\n' >"$publisher/gone-dir"
git -C "$publisher" add gone-dir
git -C "$publisher" commit -m dir-to-file >/dev/null
git -C "$publisher" push >/dev/null 2>&1
printf 'gone-dir/cache\n' >>"$primary/.git/info/exclude"
printf 'draft\n' >"$primary/gone-dir/draft"
printf 'cache\n' >"$primary/gone-dir/cache"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "local files in a replaced directory left the primary behind: $status $output"
[[ -f $primary/gone-dir && $(cat "$primary/gone-dir") == 'now a file' ]] || fail 'incoming file did not replace the directory'
[[ $(cat "$primary"/gone-dir.primary-sync-*/draft) == draft && $(cat "$primary"/gone-dir.primary-sync-*/cache) == cache ]] ||
  fail 'files inside the replaced directory were lost'

# A path whose name holds a newline cannot forge a result line.
forged=$'forged\nUPDATED\telsewhere\tok'
printf 'incoming\n' >"$publisher/$forged"
git -C "$publisher" add -A
git -C "$publisher" commit -m forged >/dev/null
git -C "$publisher" push >/dev/null 2>&1
printf 'mine\n' >"$primary/$forged"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "newline case left the primary behind: $status $output"
grep -q '^  renamed forged?UPDATED?elsewhere?ok -> ' <<<"$output" || fail "newline path was not reported on one line: $output"
[[ $(grep -c '^[A-Z]' <<<"$output") -eq 1 ]] || fail "a path forged a result line: $output"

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

# So is a multi-commit cherry-pick stopped with --no-commit, which leaves only
# the sequencer directory once its conflict is resolved and staged.
git -C "$primary" branch sequence-source 'HEAD~1'
git -C "$primary" switch --quiet sequence-source
printf 'conflicting again\n' >"$primary/file.txt"
git -C "$primary" commit -am sequence-one >/dev/null
printf 'second\n' >>"$primary/other.txt"
git -C "$primary" commit -am sequence-two >/dev/null
git -C "$primary" switch --quiet main
sync "$primary"
advance_remote sequence
sequence_head=$(git -C "$primary" rev-parse HEAD)
git -C "$primary" cherry-pick --no-commit 'sequence-source~1' sequence-source >/dev/null 2>&1 &&
  fail 'fixture sequence did not conflict'
printf 'resolved again\n' >"$primary/file.txt"
git -C "$primary" add file.txt
[[ -d $primary/.git/sequencer && ! -e $primary/.git/CHERRY_PICK_HEAD ]] || fail 'fixture did not leave only the sequencer'
sync "$primary"
[[ $status -eq 3 ]] && grep -q '^SKIPPED	.*unfinished Git operation (sequencer)' <<<"$output" ||
  fail "active sequence was not skipped: $status $output"
[[ $(git -C "$primary" rev-parse HEAD) == "$sequence_head" && $(cat "$primary/file.txt") == 'resolved again' ]] ||
  fail 'active sequence was touched'
git -C "$primary" cherry-pick --abort >/dev/null 2>&1 || { git -C "$primary" cherry-pick --quit; git -C "$primary" reset --quiet --hard; }
git -C "$primary" branch --quiet -D sequence-source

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
