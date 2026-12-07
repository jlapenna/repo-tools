#!/usr/bin/env bash
# Fast-forward a repository's primary checkout to its remote default branch.
#
# A primary checkout is never an editing surface, so uncommitted edits found
# there do not keep it behind. Edits the incoming commits do not touch stay
# where they are. Only what blocks the fast-forward is set aside, by renaming
# it in place: a rename is atomic, keeps a private file's mode and contents
# out of Git's object store, and cannot lose a save that lands mid-sync.
#
# One writer at a time: the whole decision, set-aside and fast-forward run
# under a lock in the repository's common Git directory, so two sessions
# cannot act on the same refusal.
set -uo pipefail

readonly program=repo-sync-primary
dry_run=0
lock_wait=120
target=

usage() {
  cat <<EOF
Usage: $program [--dry-run] [--lock-wait SECONDS] <checkout>

Fetch and fast-forward the primary checkout of the repository that contains
<checkout>. Prints one result line, "STATUS<TAB>primary path<TAB>detail",
followed by indented lines naming anything it set aside.

  UPDATED  fast-forwarded (exit 0)
  CURRENT  already at the remote default branch (exit 0)
  PLANNED  what --dry-run would do; no network, nothing changed (exit 0)
  SKIPPED  left as it is, by rule: not on the remote default branch, local
           commits on it, or a Git operation unfinished (exit 3)
  FAILED   could not fetch, lock, set aside or fast-forward (exit 1)

Uncommitted edits to files the incoming commits do not touch stay where they
are. Whatever blocks the fast-forward is set aside, never discarded, by
renaming it in place to "<path>.primary-sync-<UTC time>": a tracked file with
local edits that an incoming commit changes, an untracked or ignored file an
incoming commit would overwrite, and a file or directory standing where the
update needs a different one. The incoming version is then checked out
beside it. A staged version that differs from the file on disk is written
out as "<path>.primary-sync-<UTC time>.staged". Nothing is stashed, and the
set-aside names are ignored through .git/info/exclude.

Options:
  --dry-run            Report the plan without contacting the remote.
  --lock-wait SECONDS  Wait this long for another sync of the same repository
                       (default: $lock_wait).
  -h, --help           Show this help.
EOF
}

die() {
  printf '%s: %s\n' "$program" "$*" >&2
  exit 2
}

while (($#)); do
  case $1 in
    --dry-run)
      dry_run=1
      shift
      ;;
    --lock-wait)
      (($# >= 2)) || die '--lock-wait requires seconds'
      [[ $2 =~ ^[0-9]+$ ]] || die '--lock-wait requires a whole number of seconds'
      lock_wait=$2
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*)
      die "unknown argument: $1"
      ;;
    *)
      [[ -z $target ]] || die 'exactly one checkout is required'
      target=$1
      shift
      ;;
  esac
done
[[ -n $target ]] || die 'a checkout is required'
command -v git >/dev/null 2>&1 || die 'git is required'
command -v flock >/dev/null 2>&1 || die 'flock is required'
git -C "$target" rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
  die "not inside a Git work tree: $target"

primary=
while IFS= read -r -d '' field; do
  if [[ $field == worktree\ * ]]; then
    primary=${field#worktree }
    break
  fi
done < <(git -C "$target" worktree list --porcelain -z 2>/dev/null)
[[ -n $primary && -d $primary ]] || die "cannot find the primary checkout of: $target"
primary=$(realpath -e -- "$primary")

details=()
finish() {
  local status=$1
  local detail=${2//[[:cntrl:]]/?}
  local line

  # Paths are untrusted text: a newline or tab in one must not be able to
  # forge a result line or a field.
  printf '%s\t%s\t%s\n' "$status" "${primary//[[:cntrl:]]/?}" "$detail"
  for line in "${details[@]}"; do
    printf '  %s\n' "${line//[[:cntrl:]]/?}"
  done
  case $status in
    UPDATED | CURRENT | PLANNED) exit 0 ;;
    SKIPPED) exit 3 ;;
    *) exit 1 ;;
  esac
}

g() {
  git -C "$primary" "$@"
}

git_dir=$(g rev-parse --path-format=absolute --git-dir 2>/dev/null || true)
common_dir=$(g rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
if [[ -z $git_dir || -z $common_dir || $(realpath -m -- "$git_dir") != $(realpath -m -- "$common_dir") ]]; then
  finish SKIPPED 'not a primary checkout'
fi
[[ $(g rev-parse --is-bare-repository 2>/dev/null) == false ]] || finish SKIPPED 'bare repository'

if ((!dry_run)); then
  exec 9>"$common_dir/primary-sync.lock" || finish FAILED 'cannot open the sync lock'
  flock -w "$lock_wait" 9 || finish FAILED "another primary sync held the lock for ${lock_wait}s"
fi

branch=$(g symbolic-ref --quiet --short HEAD 2>/dev/null || true)
[[ -n $branch ]] || finish SKIPPED 'detached HEAD'
upstream=$(g rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || true)
remote=$(g config --get "branch.$branch.remote" 2>/dev/null || true)
merge_ref=$(g config --get "branch.$branch.merge" 2>/dev/null || true)
if [[ -z $upstream || -z $remote || $remote == . || -z $merge_ref ]]; then
  finish SKIPPED 'current branch has no remote upstream'
fi

if ((dry_run)); then
  default_ref=$(g symbolic-ref --quiet --short "refs/remotes/$remote/HEAD" 2>/dev/null || true)
  [[ -z $default_ref ]] || default_ref=refs/heads/${default_ref#"$remote/"}
else
  GIT_TERMINAL_PROMPT=0 g fetch --quiet "$remote" 2>/dev/null || finish FAILED "fetch from $remote failed"
  default_ref=$(GIT_TERMINAL_PROMPT=0 g ls-remote --symref "$remote" HEAD 2>/dev/null |
    awk '$1 == "ref:" && $3 == "HEAD" { print $2; exit }')
fi
[[ -n $default_ref ]] || finish SKIPPED "cannot determine $remote default branch"
if [[ $merge_ref != "$default_ref" || $upstream != "$remote/${default_ref#refs/heads/}" ]]; then
  finish SKIPPED "current branch is not $remote default (${default_ref#refs/heads/})"
fi

counts=$(g rev-list --left-right --count 'HEAD...@{upstream}' 2>/dev/null || true)
read -r ahead behind <<<"$counts"
if ! [[ ${ahead:-} =~ ^[0-9]+$ && ${behind:-} =~ ^[0-9]+$ ]]; then
  finish FAILED 'could not compare HEAD with upstream'
fi
if ((ahead > 0)); then
  detail="local commits on $branch: ahead $ahead"
  ((behind > 0)) && detail+=", behind $behind (diverged)"
  finish SKIPPED "$detail"
fi
((behind > 0)) || finish CURRENT "$branch"

# An unfinished merge, cherry-pick, revert, rebase, bisect or am keeps state
# that setting edits aside would discard. Leave such a checkout alone. A
# multi-commit cherry-pick or revert stopped with --no-commit leaves only the
# sequencer directory.
for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG rebase-merge rebase-apply sequencer; do
  marker_path=$(g rev-parse --path-format=absolute --git-path "$marker" 2>/dev/null || true)
  if [[ -n $marker_path && -e $marker_path ]]; then
    finish SKIPPED "unfinished Git operation ($marker)"
  fi
done
[[ -z $(g ls-files --unmerged 2>/dev/null) ]] || finish SKIPPED 'unfinished Git operation (unmerged paths)'

# Print the outermost ancestor of a path that exists in the checkout as
# something other than a directory: a file or symlink standing where one of
# the path's directories should be.
non_directory_ancestor() {
  local ancestor=$1
  local found=

  while [[ $ancestor == */* ]]; do
    ancestor=${ancestor%/*}
    if [[ -L $primary/$ancestor || (-e $primary/$ancestor && ! -d $primary/$ancestor) ]]; then
      found=$ancestor
    fi
  done
  printf '%s' "$found"
}

in_the_way=()
blocking=()
restored=()
staged_only=()
declare -A in_the_way_seen=()
mark_in_the_way() {
  [[ -n ${in_the_way_seen[$1]+present} ]] && return
  in_the_way_seen[$1]=1
  in_the_way+=("$1")
}

# Git carries edits to files the incoming commits do not touch through the
# fast-forward, and they stay where they are. What is in the way:
#   - a tracked path with local changes that the incoming commits also
#     change, whatever now sits there: an edited file, a directory that
#     replaced the file, a file kept where a deletion is staged;
#   - a file standing where one of such a path's directories was;
#   - an untracked or ignored path where an incoming commit adds one.
# A blocking path can also hold staged content that differs from the file on
# disk. That version exists only in the index, so it is written out beside
# the path before the index entry is reset.
find_what_blocks() {
  local path blocked staged
  local -A incoming=()
  local -A changed_on_disk=()

  in_the_way=()
  in_the_way_seen=()
  blocking=()
  restored=()
  staged_only=()
  while IFS= read -r -d '' path; do
    incoming[$path]=1
  done < <(g diff --name-only -z --no-renames HEAD '@{upstream}' 2>/dev/null)
  while IFS= read -r -d '' path; do
    [[ -n ${incoming[$path]+present} ]] || continue
    changed_on_disk[$path]=1
    blocking+=("$path")
    blocked=$(non_directory_ancestor "$path")
    if [[ -n $blocked ]]; then
      mark_in_the_way "$blocked"
    elif [[ -e $primary/$path || -L $primary/$path ]]; then
      mark_in_the_way "$path"
    else
      restored+=("$path")
    fi
  done < <(g diff --name-only -z --no-renames --ignore-submodules=all HEAD 2>/dev/null)
  # A staged change whose file on disk was edited back to match HEAD shows up
  # only when the index is compared: the file can stay, the index entry
  # still has to be reset.
  while IFS= read -r -d '' path; do
    [[ -n ${incoming[$path]+present} ]] || continue
    [[ -n ${changed_on_disk[$path]+present} ]] || blocking+=("$path")
    staged=$(g rev-parse --quiet --verify ":0:$path" 2>/dev/null || true)
    if [[ -n $staged ]] &&
      ! GIT_LITERAL_PATHSPECS=1 g diff --quiet --no-ext-diff -- "$path" 2>/dev/null; then
      staged_only+=("$path")
    fi
  done < <(g diff --cached --name-only -z --no-renames --ignore-submodules=all HEAD 2>/dev/null)
  while IFS= read -r -d '' path; do
    blocked=$(non_directory_ancestor "$path")
    if [[ -n $blocked ]]; then
      # A tracked file the update itself turns into a directory is Git's job.
      g cat-file -e "HEAD:$blocked" 2>/dev/null || mark_in_the_way "$blocked"
    elif [[ -e $primary/$path || -L $primary/$path ]]; then
      # So is a tracked directory the update turns into a file, unless it
      # holds untracked or ignored files: Git will not remove those, and the
      # whole directory moves aside with them.
      if ! g cat-file -e "HEAD:$path" 2>/dev/null; then
        mark_in_the_way "$path"
      elif [[ -d $primary/$path && ! -L $primary/$path &&
        -n $(GIT_LITERAL_PATHSPECS=1 g ls-files --others -- "$path/" 2>/dev/null | head -n 1) ]]; then
        mark_in_the_way "$path"
      fi
    fi
  done < <(g diff --name-only -z --no-renames --diff-filter=A HEAD '@{upstream}' 2>/dev/null)
}

find_what_blocks
if ((dry_run)); then
  detail="fast-forward $branch by $behind commit(s)"
  ((${#in_the_way[@]})) && detail+="; rename ${#in_the_way[@]} path(s) aside"
  for path in "${in_the_way[@]}"; do
    details+=("would rename $path")
  done
  for path in "${staged_only[@]}"; do
    details+=("would keep the staged version of $path beside it")
  done
  for path in "${restored[@]}"; do
    details+=("would restore $path (deleted locally, changed by the update)")
  done
  finish PLANNED "$detail"
fi

# Each pass renames what blocks, drops staged changes on the blocking paths so
# their index entries match HEAD again, and tries the fast-forward. A save
# that lands on a blocking path after its rename makes Git refuse; the next
# pass renames that save aside too.
stamp=$(date -u +%Y%m%dT%H%M%SZ)
renamed=0
declare -A reported_restore=()

# Print a name beside a path that nothing occupies yet.
free_aside_name() {
  local name=$1.primary-sync-$stamp$2
  local serial=1

  while [[ -e $primary/$name || -L $primary/$name ]]; do
    serial=$((serial + 1))
    name=$1.primary-sync-$stamp-$serial$2
  done
  printf '%s' "$name"
}

# A file that was ignored (a local credential, say) must not become an
# ordinary untracked file under its new name, where "git add -A" would pick
# it up. Ignore every set-aside name before creating the first one.
keep_aside_names_ignored() {
  local exclude=$common_dir/info/exclude
  local pattern='*.primary-sync-*'

  grep -qxF -- "$pattern" "$exclude" 2>/dev/null && return 0
  mkdir -p -- "$common_dir/info" || return 1
  {
    [[ ! -s $exclude || -z $(tail -c1 -- "$exclude") ]] || printf '\n'
    printf '%s\n' '# repo-sync-primary: paths set aside before a fast-forward' "$pattern"
  } >>"$exclude"
}

for attempt in 1 2 3 4 5; do
  if ((${#in_the_way[@]} || ${#staged_only[@]})); then
    keep_aside_names_ignored || finish FAILED 'could not ignore set-aside names in info/exclude'
  fi
  for path in "${in_the_way[@]}"; do
    [[ -e $primary/$path || -L $primary/$path ]] || continue
    aside=$(free_aside_name "$path" '')
    mv -- "$primary/$path" "$primary/$aside" ||
      finish FAILED "could not rename a path aside: $path"
    renamed=$((renamed + 1))
    details+=("renamed $path -> $aside")
  done
  for path in "${staged_only[@]}"; do
    exported=$(GIT_LITERAL_PATHSPECS=1 g checkout-index --temp -- "$path" 2>/dev/null) ||
      finish FAILED "could not keep the staged version of $path"
    exported=${exported%%$'\t'*}
    [[ -n $exported && -f $primary/$exported ]] || continue
    aside=$(free_aside_name "$path" .staged)
    if [[ ! -s $primary/$exported ]]; then
      rm -f -- "$primary/$exported"
    elif mkdir -p -- "$(dirname -- "$primary/$aside")" && mv -- "$primary/$exported" "$primary/$aside"; then
      details+=("kept the staged version of $path -> $aside")
    else
      rm -f -- "$primary/$exported"
      finish FAILED "could not keep the staged version of $path"
    fi
  done
  for path in "${restored[@]}"; do
    [[ -n ${reported_restore[$path]+present} ]] && continue
    reported_restore[$path]=1
    details+=("restored $path (deleted locally, changed by the update)")
  done
  if ((${#blocking[@]})); then
    printf '%s\0' "${blocking[@]}" |
      GIT_LITERAL_PATHSPECS=1 g reset --quiet --pathspec-from-file=- --pathspec-file-nul >/dev/null 2>&1
  fi

  # --no-overwrite-ignore refuses, instead of silently replacing, an ignored
  # local file that an incoming commit tracks. Autostash is off so Git
  # reports a blocker before moving HEAD instead of reapplying edits into
  # conflicts.
  if g -c merge.autoStash=false merge --ff-only --no-autostash --no-overwrite-ignore --quiet '@{upstream}' 2>/dev/null &&
    [[ $(g rev-parse HEAD) == $(g rev-parse '@{upstream}') ]]; then
    note=
    ((renamed > 0)) && note="; renamed $renamed path(s) to *.primary-sync-$stamp"
    finish UPDATED "$branch by $behind commit(s)$note"
  fi
  find_what_blocks
  ((${#in_the_way[@]})) || break
done

note=
((renamed > 0)) && note="; $renamed path(s) remain renamed to *.primary-sync-$stamp"
finish FAILED "fast-forward failed$note"
