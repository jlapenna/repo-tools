#!/usr/bin/env bash
# Protected contract: repo-sync-primary always fast-forwards a primary checkout
# that is on its remote default branch, never overwrites, moves away or
# deletes a file with local changes to do it, and leaves a checkout that is
# mid-operation, ahead or on another branch alone.
#
# Incident: a primary checkout sat seven commits behind for hours because
# another session's design drafts were in it, and every agent that synced it
# reported "remains behind". The prose procedure that first fixed this, and
# earlier versions of this command that stashed or moved the files in the
# way, lost or exposed files in states review kept finding. Each of those
# states is a case below.
# Consumer: `pnpm test` in ci.yml.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
sync_bin=$here/sync-primary.sh

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

test_root=$(mktemp -d)
cleanup() {
  [[ ! -s $test_root/hook-pids ]] || xargs -r kill <"$test_root/hook-pids" 2>/dev/null || true
  chmod -R u+rwX "$test_root" 2>/dev/null || true
  rm -rf -- "$test_root"
}
trap cleanup EXIT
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

# The command reports the version of the package it was installed from,
# also when it is reached through a symlink, so guidance can require a
# release that carries a given fix.
package_version=$(node -p 'require(process.argv[1]).version' "$here/../package.json")
ln -s "$sync_bin" "$test_root/installed-sync"
for invoked in "$sync_bin" "$test_root/installed-sync"; do
  [[ $(bash "$invoked" --version) == "repo-sync-primary $package_version" ]] ||
    fail "--version did not report $package_version: $(bash "$invoked" --version 2>&1)"
done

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

# The index matches HEAD: the fast-forward left nothing staged.
index_at_head() {
  git -C "$primary" diff --cached --quiet
}

# Name, type, mode, inode and content hash of everything in the work tree.
# An unchanged inode shows a file was never replaced, even by an identical
# copy.
snapshot() {
  (cd "$primary" && find . -path ./.git -prune -o \( -type f -o -type l \) -printf '%p %y %m %i ' -exec sh -c 'if [ -L "$1" ]; then readlink "$1"; else sha1sum <"$1"; fi' _ {} \; | sort)
}

# Take the update's version of a path the sync kept, so the next case starts
# from a clean file.
take_update() {
  git -C "$primary" restore -- "$@"
}

no_aside() {
  [[ ! -e $primary/.git/primary-sync ]]
}

# Given a linked worktree, the command syncs that repository's primary
# checkout and leaves the linked worktree where it was.
advance_remote first
sync "$linked"
[[ $status -eq 0 ]] || fail "clean sync exited $status: $output"
at_upstream || fail 'clean primary checkout did not fast-forward'
grep -q "^UPDATED	$primary	" <<<"$output" || fail "clean sync did not report UPDATED for the primary: $output"
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'a clean file was not updated'
[[ $(git -C "$linked" rev-parse HEAD) == "$linked_before" ]] || fail 'linked worktree moved'
sync "$primary"
[[ $status -eq 0 ]] && grep -q '^CURRENT	' <<<"$output" || fail "up-to-date primary was not CURRENT: $output"

# A tracked edit on a file the incoming commit changes does not leave the
# primary behind, and the sync does not take the file away: it stays, byte
# for byte and as the same inode, and shows as a local modification against
# the new HEAD. Nothing is stashed or moved.
advance_remote second
printf 'local edit\n' >>"$primary/file.txt"
before=$(snapshot)
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "tracked edit left the primary behind: $output"
grep -q '^UPDATED	.*kept 1 local path(s) in place' <<<"$output" || fail "kept path was not counted: $output"
grep -q '^  kept file.txt (' <<<"$output" || fail 'kept path was not listed'
[[ $(snapshot) == "$before" ]] || fail 'the sync changed a local file'
index_at_head || fail 'the index is not at HEAD after the sync'
[[ $(git -C "$primary" status --porcelain=v1) == ' M file.txt' ]] || fail "unexpected state: $(git -C "$primary" status --short)"
[[ -z $(git -C "$primary" stash list) ]] && no_aside || fail 'something was stashed or moved'
take_update file.txt
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'the update is not available from the index'

# The same holds with merge.autoStash on: Git must not move HEAD and then
# reapply the edit into a conflict.
git -C "$primary" config merge.autoStash true
advance_remote autostash
printf 'local edit\n' >>"$primary/file.txt"
before=$(snapshot)
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "autostash case left the primary behind: $output"
[[ -z $(git -C "$primary" ls-files --unmerged) && -z $(git -C "$primary" stash list) ]] || fail 'autostash ran'
[[ $(snapshot) == "$before" ]] || fail 'autostash case changed a local file'
take_update file.txt
git -C "$primary" config --unset merge.autoStash

# A save can land at any moment. Here one lands while Git is in the middle
# of its checkout, paused in another file's smudge filter: Git never writes
# the kept path, so the save survives.
printf 'slow\n' >"$publisher/a-slow.txt"
publish slow-file
sync "$primary"
cat >"$test_root/smudge" <<SMUDGE
#!/usr/bin/env bash
if [[ -e $test_root/save-during-checkout ]]; then
  rm "$test_root/save-during-checkout"
  printf 'saved during checkout\n' >>"$primary/file.txt"
fi
cat
SMUDGE
chmod +x "$test_root/smudge"
git -C "$primary" config filter.slow.smudge "$test_root/smudge"
git -C "$primary" config filter.slow.clean cat
printf 'a-slow.txt filter=slow\n' >"$primary/.git/info/attributes"
printf 'more\n' >>"$publisher/a-slow.txt"
advance_remote save-during-checkout
printf 'draft A\n' >>"$primary/file.txt"
: >"$test_root/save-during-checkout"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "save during checkout left the primary behind: $status $output"
[[ ! -e $test_root/save-during-checkout ]] || fail 'smudge fixture did not fire'
[[ $(tail -n 2 "$primary/file.txt" | tr '\n' '|') == 'draft A|saved during checkout|' ]] ||
  fail "a save made during the checkout was lost: $(tail -n 3 "$primary/file.txt")"
cmp -s "$primary/a-slow.txt" "$publisher/a-slow.txt" || fail 'the other incoming file was not checked out'
take_update file.txt

# The same save landing on a file that had no local changes, which Git
# itself replaces: the file Git replaced is kept, with the save, and
# reported.
printf 'more\n' >>"$publisher/a-slow.txt"
advance_remote save-to-clean-file
: >"$test_root/save-during-checkout"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "save to a clean file left the primary behind: $status $output"
[[ ! -e $test_root/save-during-checkout ]] || fail 'smudge fixture did not fire'
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'the clean file was not updated'
grep -q "^  moved file.txt -> $primary/.git/primary-sync/.*/unchanged/file.txt (saved to while Git was replacing the file)" <<<"$output" ||
  fail "a save to a file Git replaced was not reported: $output"
aside=$(find "$primary/.git/primary-sync" -type f)
[[ $(wc -l <<<"$aside") -eq 1 && $(tail -n 1 "$aside") == 'saved during checkout' ]] ||
  fail 'a save to a file Git replaced was lost'
rm -rf "$primary/.git/primary-sync"
rm "$primary/.git/info/attributes"

# Edits to files the incoming commit does not touch stay exactly where they
# are, staged or not, and are not even mentioned.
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
[[ $(wc -l <<<"$output") -eq 1 ]] || fail "unrelated edits were reported: $output"
[[ $(git -C "$primary" status --porcelain=v1 --untracked-files=no | sort | tr '\n' '|') == ' M other.txt|M  staged.txt|' ]] ||
  fail 'unrelated edits did not stay in place'
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'a clean file was not updated beside unrelated edits'
git -C "$primary" restore --staged --worktree staged.txt

# Untracked files the incoming commit does not add stay in place.
advance_remote untracked-ok
printf 'scratch\n' >"$primary/notes.txt"
mkdir -p "$primary/scratch-dir" && printf 'x\n' >"$primary/scratch-dir/a.txt"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "untracked files blocked the sync: $output"
[[ $(wc -l <<<"$output") -eq 1 ]] || fail 'harmless untracked files were reported'
[[ -f $primary/notes.txt && -f $primary/scratch-dir/a.txt ]] || fail 'untracked files were touched'
printf 'notes.txt\nscratch-dir/a.txt\n' >>"$primary/.git/info/exclude"

# Everything that can stand in the way at once. Files where the incoming
# commit adds one: an untracked file, one in a subdirectory, an ignored
# private file and one whose name is a glob. On tracked paths the commit
# changes: an edited file that is also partly staged, a directory that
# replaced the file, a file that replaced a tracked directory, and a private
# file kept where a deletion is staged. All of them stay untouched. A file
# deleted locally, staged or not, stays deleted and is reported. A staged version
# that differs from the file on disk exists only in the index, so it is
# saved in a ref. The private files stay out of the object store and out of
# reach of "git add". Drafts the commit does not touch stay, one still
# staged.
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
before=$(snapshot)
index_before=$(git -C "$primary" ls-files --stage | sha1sum)

git -C "$primary" fetch --quiet # --dry-run never contacts the remote itself
sync --dry-run "$primary"
[[ $status -eq 0 ]] || fail "dry-run exited $status: $output"
grep -q '^PLANNED	.*keep 8 local path(s) in place; leave 2 local deletion(s)$' <<<"$output" || fail "dry-run did not plan what to keep: $output"
[[ $(grep -c '^  would keep ' <<<"$output") -eq 10 ]] || fail 'dry-run did not list the kept paths'
grep -q '^  would save the staged version of file.txt in a ref$' <<<"$output" || fail 'dry-run did not plan the staged save'
[[ $(snapshot) == "$before" && $(git -C "$primary" ls-files --stage | sha1sum) == "$index_before" ]] ||
  fail 'dry-run changed the checkout'
[[ -z $(git -C "$primary" for-each-ref refs/primary-sync) ]] || fail 'dry-run created a ref'

sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "files in the way left the primary behind: $output"
grep -q '^UPDATED	.*kept 8 local path(s) in place; left 2 local deletion(s); staged versions saved in refs/primary-sync/' <<<"$output" ||
  fail "kept paths and the saved ref were not reported: $output"
[[ $(grep -c '^  kept ' <<<"$output") -eq 10 ]] || fail "kept paths were not listed: $output"
for deleted in doomed.txt 'Draft \[1\].md'; do
  grep -q "^  kept $deleted (deleted locally; it stays deleted)$" <<<"$output" || fail "local deletion of $deleted was not reported: $output"
done
for kept in added-two.txt scratch-dir/c.txt local.env 'config\[dev\].json' file.txt swapped was-dir uncached.cfg; do
  grep -q "^  kept $kept (" <<<"$output" || fail "$kept was not reported as kept: $output"
done
after=$(snapshot)
[[ $after == "$before" ]] || fail "the sync changed local files: $(diff <(printf '%s\n' "$before") <(printf '%s\n' "$after"))"
[[ ! -e $primary/doomed.txt && ! -e "$primary/Draft [1].md" ]] || fail 'a locally deleted file came back'
[[ $(git -C "$primary" diff --cached --name-only) == 'Draft 1.md' ]] ||
  fail "only the unrelated staged draft should differ from HEAD in the index: $(git -C "$primary" diff --cached --name-status)"
[[ $(stat -c %a "$primary/local.env") == 600 && $(stat -c %a "$primary/uncached.cfg") == 600 ]] || fail 'a private file lost its mode'
ref=$(git -C "$primary" for-each-ref --format='%(refname)' refs/primary-sync)
[[ $(wc -l <<<"$ref") -eq 1 && $(git -C "$primary" show "$ref:file.txt" | tail -n 1) == staged ]] ||
  fail 'the staged-only version was not saved in a ref'
[[ $(git -C "$primary" ls-tree -r --name-only "$ref") == file.txt ]] || fail 'the ref holds more than the staged-only version'
# The private files are invisible to status and cannot be staged; everything
# else that was kept is plainly visible.
visible=$(git -C "$primary" status --porcelain=v1 --untracked-files=all | sort)
grep -q -e local.env -e uncached.cfg <<<"$visible" && fail "a private file is visible to git: $visible"
grep -q -e local.env -e uncached.cfg <<<"$(git -C "$primary" add -A --dry-run)" && fail 'a private file can be staged'
for shown in ' M added-two.txt' ' M file.txt' ' M other.txt' ' D swapped'; do
  grep -qxF -- "$shown" <<<"$visible" || fail "expected '$shown' in: $visible"
done
git -C "$primary" cat-file --batch-all-objects --batch-check='%(objectname)' |
  while read -r object; do
    [[ $(git -C "$primary" cat-file -p "$object" 2>/dev/null | head -c 7) != secret ]] ||
      fail 'a private file was written to the object store'
  done
[[ -z $(git -C "$primary" stash list) ]] && no_aside || fail 'something was stashed or moved'
# Put the fixture back to a clean checkout.
git -C "$primary" update-ref -d "$ref"
git -C "$primary" update-index --no-skip-worktree local.env uncached.cfg
git -C "$primary" update-index --no-assume-unchanged local.env uncached.cfg
rm -rf "$primary/swapped" "$primary/was-dir" "$primary/local.env" "$primary/uncached.cfg"
git -C "$primary" restore --staged --worktree .
rm "$primary/kept.env" "$primary/configd.json"
[[ -z $(git -C "$primary" status --porcelain=v1) ]] || fail "fixture is not clean: $(git -C "$primary" status --short)"

# A staged edit whose file on disk was put back to match HEAD is the only
# local change. Git updates the file as usual, and the staged version is
# saved.
printf 'staged only\n' >>"$primary/file.txt"
git -C "$primary" add file.txt
git -C "$primary" restore --worktree --source=HEAD file.txt
advance_remote staged-only
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "staged-only edit left the primary behind: $status $output"
cmp -s "$primary/file.txt" "$publisher/file.txt" || fail 'incoming file.txt was not checked out over a staged-only edit'
ref=$(git -C "$primary" for-each-ref --format='%(refname)' refs/primary-sync)
[[ $(git -C "$primary" show "$ref:file.txt" | tail -n 1) == 'staged only' ]] || fail "staged-only version was not saved: $output"
[[ -z $(git -C "$primary" status --porcelain=v1) ]] || fail 'checkout not clean after a staged-only edit'
git -C "$primary" update-ref -d "$ref"

# A staged version keeps its exact content, mode and type in the ref: an
# empty file, an executable bit and a symlink.
printf 'tracked\n' >"$publisher/tool.sh"
printf 'tracked\n' >"$publisher/link.txt"
publish modes
sync "$primary"
: >"$primary/file.txt"
git -C "$primary" add file.txt
printf 'different on disk\n' >"$primary/file.txt"
git -C "$primary" update-index --chmod=+x tool.sh
rm "$primary/link.txt" && ln -s file.txt "$primary/link.txt"
git -C "$primary" add link.txt
rm "$primary/link.txt" && printf 'a file again\n' >"$primary/link.txt"
for changed in tool.sh link.txt; do
  printf 'v2\n' >>"$publisher/$changed"
done
advance_remote modes-two
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "staged modes left the primary behind: $status $output"
ref=$(git -C "$primary" for-each-ref --format='%(refname)' refs/primary-sync)
[[ $(git -C "$primary" cat-file -s "$ref:file.txt") -eq 0 ]] || fail 'a staged truncation was not saved'
[[ $(git -C "$primary" ls-tree "$ref" tool.sh | cut -c1-6) == 100755 ]] || fail 'a staged executable bit was not saved'
[[ $(git -C "$primary" ls-tree "$ref" link.txt | cut -c1-6) == 120000 && $(git -C "$primary" show "$ref:link.txt") == file.txt ]] ||
  fail 'a staged symlink was not saved as a symlink'
[[ $(cat "$primary/file.txt") == 'different on disk' && $(cat "$primary/link.txt") == 'a file again' ]] ||
  fail 'a file on disk was changed beside its staged version'
cmp -s "$primary/tool.sh" "$publisher/tool.sh" || fail 'a file with only a staged mode change was not updated'
[[ -z $(find "$primary" -path "$primary/.git" -prune -o -name '.merge_file_*' -print) ]] || fail 'a temporary file was left in the checkout'
git -C "$primary" update-ref -d "$ref"
take_update file.txt link.txt

# The update replaces a tracked directory with a file. Untracked and ignored
# files inside it keep the directory in place; the clean tracked file the
# update deleted goes, as it would in any fast-forward.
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
[[ $(cat "$primary/gone-dir/draft") == draft && $(cat "$primary/gone-dir/cache") == cache ]] || fail 'files inside the replaced directory were lost'
[[ ! -e $primary/gone-dir/old ]] || fail 'a clean file the update deleted is still there'
grep -q '^  kept gone-dir (' <<<"$output" || fail "the kept directory was not reported: $output"
index_at_head && no_aside || fail 'index or set-aside state is wrong after a directory was replaced'
[[ $(git -C "$primary" show :gone-dir) == 'now a file' ]] || fail 'the incoming file is not in the index'
rm -r "$primary/gone-dir" && take_update gone-dir

# The update adds a file where a local directory holds a newly staged file
# with a later unstaged edit. The directory stays, the staged version is
# saved, and the index is consistent: a second sync has nothing to do.
mkdir "$primary/new"
printf 'staged\n' >"$primary/new/local"
git -C "$primary" add new/local
printf 'unstaged\n' >>"$primary/new/local"
printf 'incoming file\n' >"$publisher/new"
publish file-over-staged-dir
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "staged file under an incoming path left the primary behind: $status $output"
index_at_head || fail "index is inconsistent after a file arrived over a staged directory: $(git -C "$primary" status --short)"
[[ $(git -C "$primary" show :new) == 'incoming file' ]] || fail 'the incoming file is not in the index'
[[ $(tail -n 1 "$primary/new/local") == unstaged ]] || fail 'file under the kept directory was lost'
ref=$(git -C "$primary" for-each-ref --format='%(refname)' refs/primary-sync)
[[ $(git -C "$primary" show "$ref:new/local") == staged ]] || fail 'staged version under the kept directory was not saved'
[[ $(grep -c '^  kept ' <<<"$output") -eq 1 ]] && grep -q '^  kept new (' <<<"$output" || fail "kept directory was not reported once: $output"
sync "$primary"
[[ $status -eq 0 ]] && grep -q '^CURRENT	' <<<"$output" || fail "second sync was not CURRENT: $output"
git -C "$primary" update-ref -d "$ref"
rm -r "$primary/new" && take_update new

# The update deletes a file that has local edits. Git needs the path gone to
# fast-forward, so the file steps out for the merge and comes back: the same
# inode, now untracked.
printf 'tracked\n' >"$publisher/removed.txt"
publish to-remove
sync "$primary"
git -C "$publisher" rm --quiet removed.txt
publish remove
printf 'my edit\n' >>"$primary/removed.txt"
inode=$(stat -c %i "$primary/removed.txt")
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "edited file deleted upstream left the primary behind: $status $output"
[[ $(tail -n 1 "$primary/removed.txt") == 'my edit' && $(stat -c %i "$primary/removed.txt") == "$inode" ]] ||
  fail 'the edited file did not stay'
grep -q '^  kept removed.txt (deleted by the update; it stays, untracked)$' <<<"$output" || fail "untracked keep was not reported: $output"
[[ $(git -C "$primary" status --porcelain=v1) == '?? removed.txt' ]] && no_aside || fail "unexpected state: $(git -C "$primary" status --short)"
rm "$primary/removed.txt"

# The same, with a save landing while the file is out of the way. Git then
# refuses, the attempt is undone, and the next attempt carries the new save.
# Neither version is lost: the newer one is in place, the older one is the
# only thing ever left under .git/primary-sync, in an owner-only directory.
printf 'tracked\n' >"$publisher/removed.txt"
publish to-remove-again
sync "$primary"
git -C "$publisher" rm --quiet removed.txt
publish remove-again
printf 'draft A\n' >>"$primary/removed.txt"
mkdir "$test_root/shim"
cat >"$test_root/shim/mv" <<SHIM
#!/usr/bin/env bash
$(command -v mv) "\$@" || exit
if [[ -e $test_root/save-late ]]; then
  rm "$test_root/save-late"
  printf 'late save\n' >"$primary/removed.txt"
fi
SHIM
chmod +x "$test_root/shim/mv"
: >"$test_root/save-late"
status=0
output=$(PATH="$test_root/shim:$PATH" bash "$sync_bin" "$primary" 2>&1) || status=$?
[[ $status -eq 0 ]] && at_upstream || fail "late save left the primary behind: $status $output"
[[ ! -e $test_root/save-late ]] || fail 'late-save fixture did not fire'
[[ $(cat "$primary/removed.txt") == 'late save' ]] || fail 'the late save is not in place'
grep -q "^  moved removed.txt -> $primary/.git/primary-sync/" <<<"$output" || fail "the older version's place was not reported: $output"
aside=$(find "$primary/.git/primary-sync" -type f)
[[ $(wc -l <<<"$aside") -eq 1 && $(tail -n 1 "$aside") == 'draft A' ]] || fail 'the older version was lost'
[[ $(stat -c %a "$primary/.git/primary-sync") == 700 ]] || fail 'the set-aside tree is not owner-only'
rm -rf "$primary/.git/primary-sync" "$primary/removed.txt" "$test_root/shim/mv"

# A tracked symlink retargeted outside the checkout, then deleted upstream:
# the link itself steps out and back, never what it points at.
ln -s ../orig-target "$publisher/outlink"
publish to-link
sync "$primary"
git -C "$publisher" rm --quiet outlink
publish remove-link
rm "$primary/outlink"
ln -s ../local-target "$primary/outlink"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "retargeted symlink deleted upstream left the primary behind: $status $output"
[[ -L $primary/outlink && $(readlink "$primary/outlink") == ../local-target ]] || fail 'the retargeted symlink did not stay'
rm "$primary/outlink"
rm -rf "$primary/.git/primary-sync"

# A hook passes another checkout while Git exports its own repository: the
# one named is the one synced.
other=$test_root/other
git clone "$remote" "$other" >/dev/null 2>&1
git -C "$other" reset --quiet --hard HEAD~1
advance_remote inherited-env
other_head=$(git -C "$other" rev-parse HEAD)
status=0
output=$(GIT_DIR=$primary/.git GIT_WORK_TREE=$primary bash "$sync_bin" "$other" 2>&1) || status=$?
[[ $status -eq 0 && $(git -C "$other" rev-parse HEAD) == $(git -C "$publisher" rev-parse HEAD) ]] ||
  fail "inherited Git environment redirected the sync: $status $output"
[[ $(git -C "$primary" rev-parse HEAD) != "$(git -C "$publisher" rev-parse HEAD)" ]] || fail 'the inherited checkout was synced instead'
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "primary did not catch up: $output"

# A private file that an in-tree .gitignore rule would un-ignore under a
# different name stays where it is when the update starts tracking a
# template at its path, and stays out of reach of "git add".
mkdir "$publisher/private"
printf 'private/*\n!private/config.*\nprivate/config.local\n' >"$publisher/.gitignore"
publish ignore-rules
sync "$primary"
mkdir -p "$primary/private"
printf 'secret2\n' >"$primary/private/config.local" && chmod 600 "$primary/private/config.local"
printf 'template\n' >"$publisher/private/config.local"
git -C "$publisher" add -f private/config.local
publish track-template
# A hook that stages everything as soon as the merge is done must not find
# the private file either: it is hidden before the merge, not after.
printf '#!/bin/sh\ngit add -A\n' >"$primary/.git/hooks/post-merge"
chmod +x "$primary/.git/hooks/post-merge"
sync "$primary"
rm "$primary/.git/hooks/post-merge"
git -C "$primary" diff --cached --quiet || fail "a post-merge hook staged a private file: $(git -C "$primary" diff --cached --name-only)"
[[ $status -eq 0 ]] && at_upstream || fail "private file under an un-ignore rule left the primary behind: $status $output"
[[ $(cat "$primary/private/config.local") == secret2 && $(stat -c %a "$primary/private/config.local") == 600 ]] ||
  fail 'private file was changed'
[[ -z $(git -C "$primary" status --porcelain=v1) && -z $(git -C "$primary" add -A --dry-run) ]] ||
  fail "a private file is visible to git add: $(git -C "$primary" status --short)"
git -C "$primary" cat-file --batch-all-objects --batch-check='%(objectname)' |
  while read -r object; do
    [[ $(git -C "$primary" cat-file -p "$object" 2>/dev/null | head -c 7) != secret2 ]] ||
      fail 'private file was written to the object store'
  done
# A later update to the same path leaves it alone again, still hidden.
printf 'template two\n' >"$publisher/private/config.local"
publish template-two
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "second update over a hidden private file failed: $status $output"
[[ $(cat "$primary/private/config.local") == secret2 && -z $(git -C "$primary" add -A --dry-run) ]] ||
  fail 'private file was changed or exposed by a later update'
git -C "$primary" update-index --no-skip-worktree private/config.local
git -C "$primary" update-index --no-assume-unchanged private/config.local
take_update private/config.local

# In a sparse checkout Git clears skip-worktree from a file that is present,
# so the private file is hidden by assume-unchanged as well and "git add -A"
# still leaves it alone.
sparse=$test_root/sparse
git clone "$remote" "$sparse" >/dev/null 2>&1
git -C "$sparse" sparse-checkout init --cone >/dev/null 2>&1
git -C "$sparse" sparse-checkout set private >/dev/null 2>&1
printf 'private/extra.local\n' >>"$sparse/.git/info/exclude"
printf 'secret3\n' >"$sparse/private/extra.local"
printf 'template\n' >"$publisher/private/extra.local"
git -C "$publisher" add -f private/extra.local
# The same update changes a file outside the sparse checkout. Its absence is
# by design, not a local deletion.
printf 'v9\n' >>"$publisher/was-dir/deep/leaf"
publish track-extra
sync "$sparse"
grep -q 'deleted locally' <<<"$output" && fail "a file outside the sparse checkout was reported as deleted locally: $output"
[[ ! -e $sparse/was-dir ]] || fail 'a file outside the sparse checkout was written'
[[ $status -eq 0 && $(git -C "$sparse" rev-parse HEAD) == $(git -C "$publisher" rev-parse HEAD) ]] ||
  fail "sparse checkout was left behind: $status $output"
[[ $(cat "$sparse/private/extra.local") == secret3 ]] || fail 'private file in a sparse checkout was changed'
[[ -z $(git -C "$sparse" add -A --dry-run) && -z $(git -C "$sparse" status --porcelain=v1) ]] ||
  fail "a private file in a sparse checkout is visible to git add: $(git -C "$sparse" status --short)"
git -C "$sparse" add -A
git -C "$sparse" diff --cached --quiet || fail 'git add -A staged a private file in a sparse checkout'
rm -rf "$sparse"
sync "$primary"

# A private file stays out of reach of "git add" through the whole life of a
# template: upstream stops ignoring the path and tracks a template there,
# then deletes the template again. The private file is untracked at the
# end, and still ignored.
printf 'local2.env\n' >>"$publisher/.gitignore"
publish ignore-local2
sync "$primary"
printf 'secret4\n' >"$primary/local2.env"
sed -i '/^local2\.env$/d' "$publisher/.gitignore"
printf 'template\n' >"$publisher/local2.env"
publish track-local2
sync "$primary"
[[ $status -eq 0 ]] && at_upstream && [[ -z $(git -C "$primary" add -A --dry-run) ]] ||
  fail "a private file was exposed when its path became tracked: $status $output"
git -C "$publisher" rm --quiet local2.env
publish delete-local2
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "a deleted template over a private file left the primary behind: $status $output"
[[ $(cat "$primary/local2.env") == secret4 ]] || fail 'the private file was changed when its template was deleted'
grep -q '^  kept local2.env (deleted by the update; it stays, untracked)$' <<<"$output" || fail "the private file was not reported: $output"
[[ -z $(git -C "$primary" add -A --dry-run) && -z $(git -C "$primary" status --porcelain=v1) ]] ||
  fail "a private file is visible to git add after its template was deleted: $(git -C "$primary" status --short)"
rm "$primary/local2.env"

# Git can fail half-way through its checkout: here a required filter fails
# on the second of two incoming files, after Git replaced the first. HEAD
# has not moved, so the files Git touched are put back and the checkout is
# as it was, with nothing missing.
printf 'tracked\n' >"$publisher/z-fail.txt"
printf 'tracked\n' >"$publisher/becomes-dir"
mkdir "$publisher/becomes-file" && printf 'tracked\n' >"$publisher/becomes-file/inner"
mkdir "$publisher/nested" && printf 'tracked\n' >"$publisher/nested/leaf"
publish filter-target
sync "$primary"
git -C "$primary" config filter.bad.smudge false
git -C "$primary" config filter.bad.clean cat
git -C "$primary" config filter.bad.required true
printf 'z-fail.txt filter=bad\n' >"$primary/.git/info/attributes"
printf 'v3\n' >>"$publisher/a-slow.txt"
printf 'v3\n' >>"$publisher/z-fail.txt"
printf 'v3\n' >>"$publisher/nested/leaf"
# The same update turns a file into a directory and a directory into a file,
# so undoing it has to clear what Git put in their places first.
git -C "$publisher" rm -r --quiet becomes-dir becomes-file
mkdir "$publisher/becomes-dir" && printf 'incoming\n' >"$publisher/becomes-dir/inner"
printf 'incoming\n' >"$publisher/becomes-file"
publish filter-fails
partial_head=$(git -C "$primary" rev-parse HEAD)
before=$(snapshot)
contents_before=$(cd "$primary" && sha1sum a-slow.txt z-fail.txt)
sync "$primary"
[[ $status -eq 1 ]] && grep -q '^FAILED	.*fast-forward failed: ' <<<"$output" || fail "a failing filter was not reported: $status $output"
[[ $(git -C "$primary" rev-parse HEAD) == "$partial_head" ]] || fail 'HEAD moved although the checkout failed'
[[ $(cd "$primary" && sha1sum a-slow.txt z-fail.txt 2>&1) == "$contents_before" ]] ||
  fail "a failed checkout left files replaced or missing: $(git -C "$primary" status --short)"
[[ $(snapshot) == "$before" ]] || fail 'a failed checkout did not put the same files back'
[[ -z $(git -C "$primary" status --porcelain=v1) ]] && no_aside || fail "a failed checkout left the primary dirty: $(git -C "$primary" status --short)"

# While that checkout is failing, someone saves a file Git has just replaced,
# with line endings Git would store as the incoming version. The bytes
# differ from what Git checks out, so the save is theirs and stays.
cat >"$test_root/smudge-bad" <<SMUDGE
#!/usr/bin/env bash
cat >/dev/null
if [[ -e $test_root/crlf-save ]]; then
  rm "$test_root/crlf-save"
  cp "$test_root/crlf-version" "$primary/a-slow.txt"
fi
if [[ -e $test_root/chmod-save ]]; then
  rm "$test_root/chmod-save"
  chmod +x "$primary/a-slow.txt"
fi
if [[ -e $test_root/swap-parent ]]; then
  rm "$test_root/swap-parent"
  mv "$primary/nested" "$test_root/nested-moved"
  ln -s "$test_root/outside" "$primary/nested"
fi
exit 1
SMUDGE
chmod +x "$test_root/smudge-bad"
git -C "$primary" config filter.bad.smudge "$test_root/smudge-bad"
printf 'z-fail.txt filter=bad\na-slow.txt text\n' >"$primary/.git/info/attributes"
sed 's/$/\r/' "$publisher/a-slow.txt" >"$test_root/crlf-version"
: >"$test_root/crlf-save"
sync "$primary"
[[ ! -e $test_root/crlf-save ]] || fail 'line-ending save fixture did not fire'
[[ $status -eq 1 && $(git -C "$primary" rev-parse HEAD) == "$partial_head" ]] || fail "a failing filter was not reported: $status $output"
cmp -s "$primary/a-slow.txt" "$test_root/crlf-version" ||
  fail "a save made during a failed checkout was lost: $(od -c "$primary/a-slow.txt" 2>&1 | head -3)"
no_aside || fail "undoing a failed checkout left files behind: $(find "$primary/.git/primary-sync")"
git -C "$primary" restore a-slow.txt
printf 'z-fail.txt filter=bad\n' >"$primary/.git/info/attributes"
[[ -z $(git -C "$primary" status --porcelain=v1) ]] || fail "the line-ending case left the primary dirty: $(git -C "$primary" status --short)"

# The same for a change of the executable bit alone: the bytes are what Git
# wrote, the mode is not.
: >"$test_root/chmod-save"
sync "$primary"
[[ ! -e $test_root/chmod-save ]] || fail 'mode-change fixture did not fire'
[[ $status -eq 1 && $(git -C "$primary" rev-parse HEAD) == "$partial_head" ]] || fail "a failing filter was not reported: $status $output"
[[ -x $primary/a-slow.txt ]] && cmp -s "$primary/a-slow.txt" "$publisher/a-slow.txt" ||
  fail "a mode change made during a failed checkout was lost: $(ls -l "$primary/a-slow.txt" 2>&1)"
no_aside || fail "undoing a failed checkout left files behind: $(find "$primary/.git/primary-sync")"
chmod -x "$primary/a-slow.txt"
git -C "$primary" restore a-slow.txt
[[ -z $(git -C "$primary" status --porcelain=v1) ]] || fail "the mode-change case left the primary dirty: $(git -C "$primary" status --short)"

# While it is failing, a directory of a file Git has just replaced becomes a
# symlink that leads out of the checkout. Nothing is removed or written
# through it: the file's earlier version is kept aside and reported.
mkdir -p "$test_root/outside/leaf/deep"
: >"$test_root/swap-parent"
sync "$primary"
[[ ! -e $test_root/swap-parent ]] || fail 'parent-swap fixture did not fire'
[[ $status -eq 1 && $(git -C "$primary" rev-parse HEAD) == "$partial_head" ]] || fail "a failing filter was not reported: $status $output"
[[ -d $test_root/outside/leaf/deep ]] || fail 'undoing a failed checkout removed directories outside the checkout'
[[ -z $(find "$test_root/outside" -type f) ]] || fail 'undoing a failed checkout wrote outside the checkout'
blocked=$(sed -n 's/^  moved nested\/leaf -> \(.*\) (its directory was replaced during the sync)$/\1/p' <<<"$output")
[[ -n $blocked && $(cat "$blocked") == tracked ]] || fail "the file's earlier version was not kept aside and reported: $output"
rm "$primary/nested"
mv "$test_root/nested-moved" "$primary/nested"
git -C "$primary" restore nested/leaf
rm -rf "$primary/.git/primary-sync" "$test_root/outside"
[[ -z $(git -C "$primary" status --porcelain=v1) ]] || fail "the parent-swap case left the primary dirty: $(git -C "$primary" status --short)"
rm "$primary/.git/info/attributes"
git -C "$primary" config --remove-section filter.bad
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "sync did not recover once the filter was fixed: $status $output"

# A path whose name holds a newline cannot forge a result line.
forged=$'forged\nUPDATED\telsewhere\tok'
printf 'incoming\n' >"$publisher/$forged"
publish forged
printf 'mine\n' >"$primary/$forged"
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "newline case left the primary behind: $status $output"
grep -q '^  kept forged?UPDATED?elsewhere?ok (' <<<"$output" || fail "newline path was not reported on one line: $output"
[[ $(grep -c '^[A-Z]' <<<"$output") -eq 1 ]] || fail "a path forged a result line: $output"
take_update "$forged"

# A fetched tree is not verified, so the update can name a path that climbs
# out of the work tree. The sync refuses the whole update.
printf 'victim\n' >"$test_root/victim"
blob=$(printf 'evil\n' | git -C "$publisher" hash-object -w --stdin)
tree_of() { # mode, name, object id -> id of a tree holding that one entry
  python3 -c 'import sys; sys.stdout.buffer.write(sys.argv[1].encode() + b" " + sys.argv[2].encode() + b"\0" + bytes.fromhex(sys.argv[3]))' "$@" |
    git -C "$publisher" hash-object -t tree -w --literally --stdin
}
climb=$(tree_of 100644 victim "$blob")
climb=$(tree_of 40000 .. "$climb")
climb=$(tree_of 40000 .. "$climb")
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
[[ $(cat "$test_root/victim") == victim && $(git -C "$primary" rev-parse HEAD) == "$climb_head" ]] ||
  fail 'the sync acted on a path outside the work tree'
git -C "$publisher" push --quiet --force origin "$safe_head:refs/heads/main" 2>/dev/null
git -C "$primary" fetch --quiet

# When the fast-forward itself fails, the attempt is undone: index, refs and
# files are as they were.
advance_remote undo
printf 'staged\n' >>"$primary/file.txt"
git -C "$primary" add file.txt
printf 'unstaged\n' >>"$primary/file.txt"
before=$(snapshot)
index_before=$(git -C "$primary" ls-files --stage | sha1sum)
cat >"$test_root/shim/git" <<SHIM
#!/usr/bin/env bash
for arg in "\$@"; do
  [[ \$arg != merge ]] || { echo 'fatal: fixture refuses to merge' >&2; exit 128; }
done
exec $(command -v git) "\$@"
SHIM
chmod +x "$test_root/shim/git"
status=0
output=$(PATH="$test_root/shim:$PATH" bash "$sync_bin" "$primary" 2>&1) || status=$?
rm "$test_root/shim/git"
[[ $status -eq 1 ]] && grep -q '^FAILED	.*fast-forward failed: fatal: fixture refuses to merge' <<<"$output" ||
  fail "a failing merge was not reported: $status $output"
[[ $(snapshot) == "$before" && $(git -C "$primary" ls-files --stage | sha1sum) == "$index_before" ]] ||
  fail 'a failed sync left the checkout changed'
[[ -z $(git -C "$primary" for-each-ref refs/primary-sync) ]] && no_aside || fail 'a failed sync left a ref or files behind'
git -C "$primary" restore --staged --worktree file.txt
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "sync did not recover after a failed merge: $status $output"

# Two sessions syncing at once: the lock makes the second one wait, so it
# sees an up-to-date checkout instead of acting on the first one's refusal.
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
[[ $(cat "$primary/raced.txt") == mine ]] || fail 'concurrent syncs changed the local file'
[[ $(cat "$test_root/race-a.out" "$test_root/race-b.out" | grep -c '^UPDATED	') -eq 1 &&
  $(cat "$test_root/race-a.out" "$test_root/race-b.out" | grep -c '^CURRENT	') -eq 1 ]] ||
  fail 'concurrent syncs should report one UPDATED and one CURRENT'
take_update raced.txt

# A hook that leaves a background process running must neither keep the
# command waiting for it nor keep the lock: this sync returns at once and
# the next one still gets the lock.
cat >"$primary/.git/hooks/post-merge" <<HOOK
#!/bin/sh
sleep 120 &
echo \$! >>"$test_root/hook-pids"
HOOK
chmod +x "$primary/.git/hooks/post-merge"
advance_remote hook-one
status=0
output=$(timeout 30 bash "$sync_bin" "$primary" 2>&1) || status=$?
[[ $status -eq 0 && -s $test_root/hook-pids ]] ||
  fail "sync waited for a hook's background process, or the hook did not run: $status $output"
rm "$primary/.git/hooks/post-merge"
advance_remote hook-two
status=0
output=$(timeout 30 bash "$sync_bin" --lock-wait 2 "$primary" 2>&1) || status=$?
[[ $status -eq 0 ]] && at_upstream || fail "a hook's background process kept the sync lock: $status $output"
xargs -r kill <"$test_root/hook-pids" 2>/dev/null || true
: >"$test_root/hook-pids"

# Another session switches the checkout to a tracking topic branch while the
# fetch is on the wire. The sync decides from what is checked out afterwards:
# the topic branch is not fast-forwarded and nothing about it changes.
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
[[ $(tail -n 1 "$primary/file.txt") == 'local edit' ]] && git -C "$primary" diff --cached --quiet || fail 'the topic branch was changed'
git -C "$primary" restore file.txt
git -C "$primary" switch --quiet main
rm "$test_root/shim/git"

# The same switch landing later, after the sync has prepared the checkout
# and just before Git would merge: the sync stops and leaves nothing of its
# own behind. The second time the checkout moves to a branch that already
# holds the incoming files, which are that branch's and stay as they are.
git -C "$primary" branch --quiet --no-track ahead
for late_branch in topic ahead; do
  sync "$primary"
  advance_remote "switch-late-$late_branch"
  cat >"$test_root/shim/cp" <<SHIM
#!/usr/bin/env bash
$(command -v cp) "\$@" || exit
if [[ -e $test_root/switch-late && " \$* " == *" -Pl "* ]]; then
  rm "$test_root/switch-late"
  [[ $late_branch != ahead ]] || $(command -v git) -C "$primary" branch --quiet --force ahead origin/main
  $(command -v git) -C "$primary" switch --quiet $late_branch
fi
SHIM
  chmod +x "$test_root/shim/cp"
  : >"$test_root/switch-late"
  status=0
  output=$(PATH="$test_root/shim:$PATH" bash "$sync_bin" "$primary" 2>&1) || status=$?
  rm "$test_root/shim/cp"
  [[ ! -e $test_root/switch-late ]] || fail 'late branch-switch fixture did not fire'
  [[ $status -eq 1 ]] && grep -q '^FAILED	.*the checkout changed branch or commit during the sync' <<<"$output" ||
    fail "a branch switched just before the merge was not reported: $status $output"
  [[ $(git -C "$primary" symbolic-ref --short HEAD) == "$late_branch" && -z $(git -C "$primary" status --porcelain=v1) ]] && no_aside ||
    fail "a sync stopped before the merge left something behind on $late_branch: $(git -C "$primary" status --short; find "$primary/.git/primary-sync" 2>/dev/null)"
  [[ $late_branch != ahead ]] || cmp -s "$primary/file.txt" "$publisher/file.txt" ||
    fail 'a sync stopped before the merge replaced a file of the branch the checkout moved to'
  git -C "$primary" switch --quiet main
done
git -C "$primary" branch --quiet -D ahead
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "primary did not fast-forward once it was back on main: $output"

# An unfinished Git operation is left alone: with a cherry-pick stopped on a
# conflict and its resolution staged, nothing changes, and the cherry-pick
# can still be continued.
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
index_before=$(git -C "$primary" ls-files --stage | sha1sum)
sync "$primary"
[[ $status -eq 3 ]] || fail "unfinished cherry-pick should exit 3, got $status: $output"
grep -q '^SKIPPED	.*unfinished Git operation (CHERRY_PICK_HEAD)' <<<"$output" || fail 'unfinished cherry-pick was not reported'
[[ $(git -C "$primary" rev-parse HEAD) == "$operation_head" && $(git -C "$primary" ls-files --stage | sha1sum) == "$index_before" ]] ||
  fail 'checkout changed during a cherry-pick'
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

# So is one on a differently named local branch that tracks the remote
# default branch: it is not the base branch, and it is not advanced.
advance_remote tracking-branch
git -C "$primary" switch --quiet -c review-preview --track origin/main
preview_head=$(git -C "$primary" rev-parse HEAD)
sync "$primary"
[[ $status -eq 3 ]] && grep -q 'current branch is not origin default (main)' <<<"$output" ||
  fail "a branch that only tracks the default branch was not skipped: $status $output"
[[ $(git -C "$primary" rev-parse HEAD) == "$preview_head" ]] || fail 'a branch that only tracks the default branch moved'
git -C "$primary" switch --quiet main
git -C "$primary" branch --quiet -D review-preview
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "primary did not fast-forward once it was back on main: $output"

# So is the default branch when it follows another remote: a mirror that is
# behind would otherwise be reported as current while origin is ahead.
git clone --quiet --bare "$remote" "$test_root/mirror.git"
git -C "$primary" remote add mirror "$test_root/mirror.git"
git -C "$primary" fetch --quiet mirror
git -C "$primary" branch --quiet --set-upstream-to=mirror/main main
advance_remote behind-mirror
mirror_head=$(git -C "$primary" rev-parse HEAD)
sync "$primary"
[[ $status -eq 3 ]] && grep -q '^SKIPPED	.*current branch tracks mirror, not origin$' <<<"$output" ||
  fail "a base branch that follows another remote was not skipped: $status $output"
[[ $(git -C "$primary" rev-parse HEAD) == "$mirror_head" ]] || fail 'a base branch that follows another remote moved'
git -C "$primary" branch --quiet --set-upstream-to=origin/main main
git -C "$primary" remote remove mirror
sync "$primary"
[[ $status -eq 0 ]] && at_upstream || fail "primary did not fast-forward once it followed origin again: $output"

echo 'repo-sync-primary contract passed'
