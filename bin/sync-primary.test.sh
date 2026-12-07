#!/usr/bin/env bash
# Protected contract: repo-sync-primary always fast-forwards a primary checkout
# that is on its remote default branch, sets aside only what blocks the
# fast-forward by moving it under .git/primary-sync/, never discards or
# silently overwrites a local file, and leaves a checkout that is
# mid-operation, ahead or on another branch alone.
#
# Incident: a primary checkout sat seven commits behind for hours because
# another session's design drafts were in it, and every agent that synced it
# reported "remains behind". The prose procedure that first fixed this, and
# the first versions of this command, lost or exposed files in states review
# kept finding. Each of those states is a case below.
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

publish() {
  git -C "$publisher" add -A
  git -C "$publisher" commit -m "$1" >/dev/null
  git -C "$publisher" push >/dev/null 2>&1
}

advance_remote() {
  printf '%s\n' "$1" >>"$publisher/file.txt"
  publish "$1"
}

at_upstream() {
  [[ $(git -C "$primary" rev-parse HEAD) == $(git -C "$publisher" rev-parse HEAD) ]]
}

# Sets `found` to every set-aside copy of a path: aside files <path> for
# what was on disk, aside staged <path> for a version that was only staged.
aside() {
  local root
  found=()
  for root in "$primary"/.git/primary-sync/*/; do
    if [[ -e $root$1/$2 || -L $root$1/$2 ]]; then
      found+=("$root$1/$2")
    fi
  done
}

clear_aside() {
  rm -rf -- "$primary/.git/primary-sync"
}

# Nothing left for Git to see: no modified, staged or untracked path, and
# nothing "git add -A" would pick up.
assert_clean() {
  [[ -z $(git -C "$primary" status --porcelain=v1) && -z $(git -C "$primary" add -A --dry-run) ]] ||
    fail "$1: $(git -C "$primary" status --short)"
}

# Given a linked worktree, the command syncs that repository's primary
# checkout and leaves the linked worktree where it was.
advance_remote first
sync "$linked"
[[ $status -eq 0 ]] || fail "clean sync exited $status: $output"
at_upstream || fail 'clean primary checkout did not fast-forward'
grep -q "^UPDATED	$primary	" <<<"$output" || fail "clean sync did not report UPDATED for the primary: $output"
[[ $(git -C "$linked" rev-parse HEAD) == "$linked_before" ]] || fail 'linked worktree moved'
[[ ! -e $primary/.git/primary-sync ]] || fail 'a clean sync left a set-aside directory'
sync "$primary"
[[ $status -eq 0 ]] && grep -q '^CURRENT	' <<<"$output" || fail "up-to-date primary was not CURRENT: $output"

# A tracked edit on a file the incoming commit changes does not leave the
# primary behind: the edited file moves under .git/primary-sync and the
# incoming version is checked out. Nothing is stashed.
advance_remote second
printf 'local edit\n' >>"$primary/file.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "tracked edit left the primary behind: $output"
grep -q '^UPDATED	.*moved 1 path(s) under ' <<<"$output" || fail "move was not reported: $output"
grep -q "^  moved file.txt -> $primary/.git/primary-sync/.*/files/file.txt$" <<<"$output" || fail 'moved path was not listed'
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'incoming file.txt was not checked out'
assert_clean 'primary not clean after sync'
aside files file.txt
[[ ${#found[@]} -eq 1 && $(tail -n 1 "${found[0]}") == 'local edit' ]] || fail 'set-aside file does not hold the edit'
[[ -z $(git -C "$primary" stash list) ]] || fail 'something was stashed'
clear_aside

# The same holds with merge.autoStash on: Git must not move HEAD and then
# reapply the edit into a conflict.
git -C "$primary" config merge.autoStash true
advance_remote autostash
printf 'local edit\n' >>"$primary/file.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "autostash case left the primary behind: $output"
[[ -z $(git -C "$primary" ls-files --unmerged) ]] || fail 'autostash left unmerged paths'
assert_clean 'autostash reapplied the edit'
[[ -z $(git -C "$primary" stash list) ]] || fail 'autostash left a stash entry'
aside files file.txt
[[ ${#found[@]} -eq 1 && $(tail -n 1 "${found[0]}") == 'local edit' ]] || fail 'autostash case lost the edit'
clear_aside
git -C "$primary" config --unset merge.autoStash

# A save that lands on a blocking file just after it was moved is not
# overwritten: Git refuses, and the next pass moves that save aside too.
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
aside files file.txt
[[ ${#found[@]} -eq 2 ]] || fail "expected the draft and the late save: $output"
[[ $(cat "${found[@]}" | grep -c -e '^draft A$' -e '^late save$') -eq 2 ]] || fail 'the draft or the late save was lost'
clear_aside

# Edits to files the incoming commit does not touch stay exactly where they
# are, staged or not: a live draft in the primary survives the fast-forward.
printf 'tracked\n' >"$publisher/other.txt"
printf 'tracked\n' >"$publisher/staged.txt"
publish unrelated-files
sync "$primary"
printf 'draft\n' >>"$primary/other.txt"
printf 'staged draft\n' >>"$primary/staged.txt"
git -C "$primary" add staged.txt
advance_remote unrelated
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "unrelated edits left the primary behind: $output"
[[ $(wc -l <<<"$output") -eq 1 && ! -e $primary/.git/primary-sync ]] || fail "unrelated edits were set aside: $output"
[[ $(git -C "$primary" status --porcelain=v1 --untracked-files=no | sort | tr '\n' '|') == ' M other.txt|M  staged.txt|' ]] ||
  fail 'unrelated edits did not stay in place'
git -C "$primary" restore --staged --worktree staged.txt

# Untracked files the incoming commit does not add stay in place.
advance_remote untracked-ok
printf 'scratch\n' >"$primary/notes.txt"
mkdir -p "$primary/scratch-dir" && printf 'x\n' >"$primary/scratch-dir/a.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "untracked files blocked the sync: $output"
[[ $(wc -l <<<"$output") -eq 1 && ! -e $primary/.git/primary-sync ]] || fail 'harmless untracked files were set aside'
[[ -f $primary/notes.txt && -f $primary/scratch-dir/a.txt ]] || fail 'untracked files were touched'
printf 'notes.txt\nscratch-dir/a.txt\n' >>"$primary/.git/info/exclude"

# Only what blocks is set aside. Files sitting where the incoming commit adds
# one: an untracked file, one in a subdirectory, an ignored private file
# (which keeps its mode and stays out of the object store) and one whose
# name is a glob. Whatever sits on a tracked path the commit changes: an
# edited file, a directory that replaced the file, a file that replaced a
# tracked directory, and a private file kept where a deletion is staged. A
# staged version that differs from the file on disk exists only in the
# index, so it is written out too. The drafts the commit does not touch
# stay, one of them still staged.
printf 'tracked\n' >"$publisher/doomed.txt"
printf 'tracked\n' >"$publisher/swapped"
mkdir -p "$publisher/was-dir/deep" && printf 'tracked\n' >"$publisher/was-dir/deep/leaf"
printf 'tracked\n' >"$publisher/uncached.cfg"
printf 'tracked\n' >"$publisher/Draft [1].md"
printf 'tracked\n' >"$publisher/Draft 1.md"
publish collide
sync "$primary"
printf 'incoming two\n' >"$publisher/added-two.txt"
mkdir -p "$publisher/scratch-dir" && printf 'incoming two\n' >"$publisher/scratch-dir/c.txt"
printf 'incoming two\n' >"$publisher/local.env"
printf 'incoming two\n' >"$publisher/config[dev].json"
for changed in file.txt doomed.txt swapped was-dir/deep/leaf uncached.cfg 'Draft [1].md'; do
  printf 'v2\n' >>"$publisher/$changed"
done
publish collide-two
printf 'mine\n' >"$primary/added-two.txt"
printf 'mine\n' >"$primary/scratch-dir/c.txt"
printf 'local.env\nkept.env\nignored-inside\nuncached.cfg\nconfigd.json\n' >>"$primary/.git/info/exclude"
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
grep -q '^PLANNED	.*move 8 path(s) aside$' <<<"$output" || fail "dry-run did not plan the set-aside: $output"
[[ $(grep -c '^  would move ' <<<"$output") -eq 8 ]] || fail 'dry-run did not list the moves'
grep -q '^  would keep the staged version of file.txt$' <<<"$output" || fail 'dry-run did not plan the staged copy'
[[ $(grep -c '^  would restore ' <<<"$output") -eq 2 ]] || fail 'dry-run did not list the two locally deleted files'
[[ $(cat "$primary/added-two.txt") == mine && -d $primary/swapped && ! -e $primary/.git/primary-sync ]] ||
  fail 'dry-run touched the checkout'

sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "files in the way left the primary behind: $output"
grep -q '^UPDATED	.*moved 8 path(s) under ' <<<"$output" || fail "moves were not reported: $output"
[[ $(grep -c '^  moved ' <<<"$output") -eq 8 ]] || fail 'moved paths were not listed'
[[ $(grep -c '^  restored ' <<<"$output") -eq 2 ]] || fail 'locally deleted files were not listed'
for incoming in added-two.txt scratch-dir/c.txt local.env 'config[dev].json'; do
  [[ $(cat "$primary/$incoming") == 'incoming two' ]] || fail "incoming $incoming was not checked out"
  aside files "$incoming"
  [[ ${#found[@]} -eq 1 && -f ${found[0]} ]] || fail "$incoming was not set aside"
done
for changed in file.txt doomed.txt swapped was-dir/deep/leaf uncached.cfg 'Draft [1].md'; do
  cmp -s "$primary/$changed" "$publisher/$changed" || fail "incoming $changed was not checked out"
done
aside files added-two.txt
[[ $(cat "${found[0]}") == mine ]] || fail 'set-aside file lost its contents'
aside files local.env
[[ $(cat "${found[0]}") == secret && $(stat -c %a "${found[0]}") == 600 ]] || fail 'ignored local file lost its contents or mode'
aside files file.txt
[[ ${#found[@]} -eq 1 && $(tail -n 1 "${found[0]}") == 'unstaged on top' ]] || fail 'edited file lost its unstaged lines'
aside staged file.txt
[[ ${#found[@]} -eq 1 && $(tail -n 1 "${found[0]}") == staged ]] || fail 'staged-only version was lost'
aside files swapped
[[ $(cat "${found[0]}/untracked-inside") == inside && $(cat "${found[0]}/ignored-inside") == inside ]] ||
  fail 'files inside the replacing directory were lost'
aside files was-dir
[[ $(cat "${found[0]}") == 'now a file' ]] || fail 'file that replaced a tracked directory was lost'
aside files uncached.cfg
[[ $(cat "${found[0]}") == secret && $(stat -c %a "${found[0]}") == 600 ]] ||
  fail 'private file at a staged-deletion path lost its contents or mode'
[[ -f $primary/notes.txt && -f $primary/scratch-dir/a.txt ]] || fail 'unrelated untracked files were touched'
[[ $(cat "$primary/kept.env") == kept && $(cat "$primary/configd.json") == other ]] ||
  fail 'an unrelated ignored or glob-matched file was touched'
[[ $(git -C "$primary" diff --name-only -z | tr '\0' '|') == 'other.txt|' &&
  $(git -C "$primary" diff --cached --name-only -z | tr '\0' '|') == 'Draft 1.md|' ]] ||
  fail "only the two untouched drafts should remain, one still staged: $(git -C "$primary" status --short --untracked-files=no)"
[[ -z $(git -C "$primary" status --porcelain=v1 --untracked-files=all | grep -v -e ' other.txt$' -e 'Draft 1.md') ]] ||
  fail "the sync left something for Git to pick up: $(git -C "$primary" status --short)"
[[ -z $(git -C "$primary" stash list) ]] || fail 'something was stashed'
git -C "$primary" cat-file --batch-all-objects --batch-check='%(objectname)' |
  while read -r object; do
    [[ $(git -C "$primary" cat-file -p "$object" 2>/dev/null | head -c 7) != secret ]] ||
      fail 'ignored private file was written to the object store'
  done
git -C "$primary" restore --staged --worktree other.txt 'Draft 1.md'
clear_aside

# A staged edit whose file on disk was put back to match HEAD still blocks.
# The file stays; the staged version is written out.
printf 'staged only\n' >>"$primary/file.txt"
git -C "$primary" add file.txt
git -C "$primary" restore --worktree --source=HEAD file.txt
advance_remote staged-only
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "staged-only edit left the primary behind: $status $output"
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'incoming file.txt was not checked out over a staged-only edit'
aside staged file.txt
[[ ${#found[@]} -eq 1 && $(tail -n 1 "${found[0]}") == 'staged only' ]] || fail "staged-only version was not kept: $output"
aside files file.txt
[[ ${#found[@]} -eq 0 ]] || fail 'a file matching HEAD was moved'
clear_aside

# A staged truncation is a version too, even though it is empty.
: >"$primary/file.txt"
git -C "$primary" add file.txt
printf 'different on disk\n' >"$primary/file.txt"
advance_remote truncated
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "staged truncation left the primary behind: $status $output"
aside staged file.txt
[[ ${#found[@]} -eq 1 && -f ${found[0]} && ! -s ${found[0]} ]] || fail "staged truncation was not kept: $output"
aside files file.txt
[[ ${#found[@]} -eq 1 && $(cat "${found[0]}") == 'different on disk' ]] || fail 'file on disk was lost beside a staged truncation'
assert_clean 'primary not clean after a staged truncation'
clear_aside

# The update replaces a tracked directory with a file. Untracked and ignored
# files inside it move aside with the directory instead of blocking.
mkdir "$publisher/gone-dir" && printf 'tracked\n' >"$publisher/gone-dir/old"
publish dir
sync "$primary"
git -C "$publisher" rm -r --quiet gone-dir
printf 'now a file\n' >"$publisher/gone-dir"
publish dir-to-file
printf 'gone-dir/cache\n' >>"$primary/.git/info/exclude"
printf 'draft\n' >"$primary/gone-dir/draft"
printf 'cache\n' >"$primary/gone-dir/cache"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "local files in a replaced directory left the primary behind: $status $output"
[[ -f $primary/gone-dir && $(cat "$primary/gone-dir") == 'now a file' ]] || fail 'incoming file did not replace the directory'
aside files gone-dir
[[ $(cat "${found[0]}/draft") == draft && $(cat "${found[0]}/cache") == cache ]] || fail 'files inside the replaced directory were lost'
assert_clean 'primary not clean after a directory was replaced'
clear_aside

# The update adds a file where a local directory holds a newly staged file
# with a later unstaged edit. The whole directory moves once, the staged
# version is kept separately, and the incoming file is really there.
mkdir "$primary/new"
printf 'staged\n' >"$primary/new/local"
git -C "$primary" add new/local
printf 'unstaged\n' >>"$primary/new/local"
printf 'incoming file\n' >"$publisher/new"
publish file-over-staged-dir
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "staged file under an incoming path left the primary behind: $status $output"
[[ -f $primary/new && $(cat "$primary/new") == 'incoming file' ]] || fail "incoming file is missing after the sync: $output"
assert_clean 'index or work tree is inconsistent after a file replaced a staged directory'
[[ $(grep -c '^  moved ' <<<"$output") -eq 1 ]] || fail "parent and child were both reported as moved: $output"
aside files new
[[ ${#found[@]} -eq 1 && $(tail -n 1 "${found[0]}/local") == unstaged ]] || fail 'file under the replaced directory was lost'
aside staged new/local
[[ ${#found[@]} -eq 1 && $(cat "${found[0]}") == staged ]] || fail 'staged version under the replaced directory was lost'
sync "$primary"
[[ $status -eq 0 ]] && grep -q '^CURRENT	' <<<"$output" || fail "second sync was not CURRENT: $output"
assert_clean 'second sync changed the checkout'
clear_aside

# A private file that an in-tree .gitignore rule would un-ignore under any
# new name beside it still cannot be staged: set-aside files leave the work
# tree altogether.
mkdir "$publisher/private"
printf 'private/*\n!private/config.*\nprivate/config.local\n' >"$publisher/.gitignore"
publish ignore-rules
sync "$primary"
mkdir -p "$primary/private"
printf 'secret2\n' >"$primary/private/config.local" && chmod 600 "$primary/private/config.local"
printf 'template\n' >"$publisher/private/config.local"
git -C "$publisher" add -f private/config.local
publish track-template
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "private file under an un-ignore rule left the primary behind: $status $output"
[[ $(cat "$primary/private/config.local") == template ]] || fail 'incoming template was not checked out'
assert_clean 'a set-aside private file is visible to git add'
aside files private/config.local
[[ ${#found[@]} -eq 1 && $(cat "${found[0]}") == secret2 && $(stat -c %a "${found[0]}") == 600 ]] ||
  fail 'private file lost its contents or mode'
git -C "$primary" cat-file --batch-all-objects --batch-check='%(objectname)' |
  while read -r object; do
    [[ $(git -C "$primary" cat-file -p "$object" 2>/dev/null | head -c 7) != secret2 ]] ||
      fail 'private file was written to the object store'
  done
clear_aside

# A path whose name holds a newline cannot forge a result line.
forged=$'forged\nUPDATED\telsewhere\tok'
printf 'incoming\n' >"$publisher/$forged"
publish forged
printf 'mine\n' >"$primary/$forged"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "newline case left the primary behind: $status $output"
grep -q '^  moved forged?UPDATED?elsewhere?ok -> ' <<<"$output" || fail "newline path was not reported on one line: $output"
[[ $(grep -c '^[A-Z]' <<<"$output") -eq 1 ]] || fail "a path forged a result line: $output"
clear_aside

# A directory in the way that holds another Git checkout is not moved: that
# would break it. Nothing changes and the failure names it.
printf 'incoming\n' >"$publisher/nested"
publish nested
mkdir "$primary/nested"
git -c init.defaultBranch=main init "$primary/nested/inner" >/dev/null
nested_head=$(git -C "$primary" rev-parse HEAD)
sync "$primary"
[[ $status -eq 1 ]] && grep -q '^FAILED	.*holds another Git checkout: nested' <<<"$output" ||
  fail "nested checkout in the way did not fail: $status $output"
[[ $(git -C "$primary" rev-parse HEAD) == "$nested_head" && -d $primary/nested/inner/.git ]] ||
  fail 'nested checkout was moved'
rm -rf "$primary/nested" "$primary/.git/primary-sync"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "sync did not recover once the nested checkout was gone: $output"

# A fetched tree is not verified, so the update can name a path that climbs
# out of the work tree. The sync refuses before touching anything, and the
# file such a path points at stays where it is. The set-aside tree itself is
# owner-only.
printf 'victim\n' >"$test_root/victim"
blob=$(printf 'evil\n' | git -C "$publisher" hash-object -w --stdin)
tree_of() { # mode, name, object id -> id of a tree holding that one entry
  python3 -c 'import sys; sys.stdout.buffer.write(sys.argv[1].encode() + b" " + sys.argv[2].encode() + b"\0" + bytes.fromhex(sys.argv[3]))' "$@" |
    git -C "$publisher" hash-object -t tree -w --literally --stdin
}
climb=$(tree_of 100644 victim "$blob")
climb=$(tree_of 40000 .. "$climb")
climb=$(tree_of 40000 .. "$climb")
git -C "$publisher" read-tree HEAD
main_tree=$(git -C "$publisher" ls-tree HEAD | {
  cat
  printf '040000 tree %s\ta\n' "$climb"
} | git -C "$publisher" mktree)
safe_head=$(git -C "$publisher" rev-parse HEAD)
evil=$(git -C "$publisher" commit-tree "$main_tree" -p "$safe_head" -m climb)
git -C "$publisher" push --quiet origin "$evil:refs/heads/main" 2>/dev/null
climb_head=$(git -C "$primary" rev-parse HEAD)
sync "$primary"
[[ $status -eq 1 ]] && grep -q '^FAILED	.*holds a path Git will not check out: a/../../victim' <<<"$output" ||
  fail "a path climbing out of the work tree was not refused: $status $output"
[[ $(cat "$test_root/victim") == victim && $(git -C "$primary" rev-parse HEAD) == "$climb_head" && ! -e $primary/.git/primary-sync ]] ||
  fail 'the sync acted on a path outside the work tree'
git -C "$publisher" push --quiet --force origin "$safe_head:refs/heads/main" 2>/dev/null
git -C "$primary" fetch --quiet
advance_remote owner-only
printf 'local edit\n' >>"$primary/file.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "sync did not recover after the unsafe update was withdrawn: $status $output"
[[ $(stat -c %a "$primary/.git/primary-sync") == 700 ]] || fail 'the set-aside tree is not owner-only'
clear_aside

# Two sessions syncing at once: the lock makes the second one wait, so it
# sees an up-to-date checkout instead of acting on the first one's refusal
# and moving the file the update just tracked.
printf 'incoming three\n' >"$publisher/raced.txt"
publish raced
printf 'mine\n' >"$primary/raced.txt"
bash "$sync_bin" "$primary" >"$test_root/race-a.out" 2>&1 &
pid_a=$!
bash "$sync_bin" "$primary" >"$test_root/race-b.out" 2>&1 &
pid_b=$!
wait "$pid_a" || fail "first concurrent sync failed: $(cat "$test_root/race-a.out")"
wait "$pid_b" || fail "second concurrent sync failed: $(cat "$test_root/race-b.out")"
at_upstream || fail 'concurrent syncs left the primary behind'
[[ $(cat "$primary/raced.txt") == 'incoming three' ]] || fail 'concurrent sync removed the newly tracked file'
aside files raced.txt
[[ ${#found[@]} -eq 1 && $(cat "${found[0]}") == mine ]] || fail 'concurrent syncs did not keep exactly one set-aside copy'
[[ $(cat "$test_root/race-a.out" "$test_root/race-b.out" | grep -c '^UPDATED	') -eq 1 &&
  $(cat "$test_root/race-a.out" "$test_root/race-b.out" | grep -c '^CURRENT	') -eq 1 ]] ||
  fail 'concurrent syncs should report one UPDATED and one CURRENT'
clear_aside

# Another session switches the checkout to a tracking topic branch while the
# fetch is on the wire. The sync decides from what is checked out afterwards:
# the topic branch is not fast-forwarded and its edit is not set aside.
git -C "$publisher" switch --quiet -c topic
printf 'topic\n' >"$publisher/topic.txt"
git -C "$publisher" add topic.txt
git -C "$publisher" commit -m topic >/dev/null
git -C "$publisher" push -u origin topic >/dev/null 2>&1
git -C "$primary" fetch --quiet
git -C "$primary" branch --quiet --track topic origin/topic
printf 'topic two\n' >>"$publisher/file.txt"
git -C "$publisher" commit -am topic-two >/dev/null
git -C "$publisher" push >/dev/null 2>&1
git -C "$publisher" switch --quiet main
advance_remote while-switching
printf 'local edit\n' >>"$primary/file.txt"
topic_head=$(git -C "$primary" rev-parse topic)
cat >"$test_root/shim/git" <<SHIM
#!/usr/bin/env bash
real=$(command -v git)
if [[ -e $test_root/switch-during-fetch ]]; then
  for arg in "\$@"; do
    if [[ \$arg == fetch ]]; then
      rm "$test_root/switch-during-fetch"
      "\$real" "\$@"
      result=\$?
      "\$real" -C "$primary" switch --quiet topic
      exit \$result
    fi
  done
fi
exec "\$real" "\$@"
SHIM
chmod +x "$test_root/shim/git"
: >"$test_root/switch-during-fetch"
status=0
output=$(PATH="$test_root/shim:$PATH" bash "$sync_bin" "$primary" 2>&1) || status=$?
[[ ! -e $test_root/switch-during-fetch ]] || fail 'branch-switch fixture did not fire'
[[ $status -eq 3 ]] && grep -q '^SKIPPED	.*current branch is not origin default (main)' <<<"$output" ||
  fail "a branch switched during the fetch was not skipped: $status $output"
[[ $(git -C "$primary" symbolic-ref --short HEAD) == topic && $(git -C "$primary" rev-parse HEAD) == "$topic_head" ]] ||
  fail 'the topic branch was fast-forwarded'
[[ $(tail -n 1 "$primary/file.txt") == 'local edit' && ! -e $primary/.git/primary-sync ]] ||
  fail 'the topic branch edit was set aside'
git -C "$primary" restore file.txt
git -C "$primary" switch --quiet main
rm "$test_root/shim/git"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "primary did not fast-forward once it was back on main: $output"

# An unfinished Git operation is left alone: with a cherry-pick stopped on a
# conflict and its resolution staged, nothing is set aside, HEAD stays, and
# the cherry-pick can still be continued.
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
[[ ! -e $primary/.git/primary-sync && $(cat "$primary/file.txt") == resolved ]] || fail 'cherry-pick resolution was touched'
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
git -C "$primary" cherry-pick --abort >/dev/null 2>&1 || {
  git -C "$primary" cherry-pick --quit
  git -C "$primary" reset --quiet --hard
}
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
