#!/usr/bin/env bash
# Fast-forward a repository's primary checkout to its remote default branch.
#
# A primary checkout is never an editing surface, so uncommitted edits found
# there do not keep it behind. Edits the incoming commits do not touch stay
# where they are. Only what blocks the fast-forward is set aside: a tracked
# edit in a labelled stash, anything else in the way renamed in place.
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
are. An edit that blocks the fast-forward is set aside, never discarded:
  - a tracked edit goes into "git stash" with a message starting
    "primary-sync". List it with "git stash list"; check what it holds with
    "git stash show --name-status <entry>" and restore the paths you want in
    a feature worktree with "git restore --source=<entry> -- <path>".
  - an untracked or ignored file an incoming commit would overwrite, and
    anything standing on a stashed path that is not a tracked edit, is
    renamed in place to "<path>.primary-sync-<UTC time>".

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
  local detail=${2//[[:space:]]/ }
  local line

  printf '%s\t%s\t%s\n' "$status" "$primary" "$detail"
  for line in "${details[@]}"; do
    printf '  %s\n' "$line"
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
# that setting edits aside would discard. Leave such a checkout alone.
for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG rebase-merge rebase-apply; do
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
declare -A in_the_way_seen=()
mark_in_the_way() {
  [[ -n ${in_the_way_seen[$1]+present} ]] && return
  in_the_way_seen[$1]=1
  in_the_way+=("$1")
}

# Git carries edits to files the incoming commits do not touch through the
# fast-forward, and they stay where they are. What is in the way:
#   - a tracked edit on a path the incoming commits change: stashed;
#   - an untracked or ignored path where an incoming commit adds one: renamed
#     in place, which keeps a private file's mode and contents out of the
#     object store;
#   - whatever sits on a path being stashed without being a tracked edit,
#     because the stash restores the tracked version over it: a directory
#     that replaced a tracked file, a file that replaced a tracked directory,
#     and a file kept where a deletion is staged. Renamed in place too.
suffix=.primary-sync-$(date -u +%Y%m%dT%H%M%SZ)
stash_paths=()
staged_deletions=()
declare -A incoming=()
while IFS= read -r -d '' path; do
  incoming[$path]=1
done < <(g diff --name-only -z --no-renames HEAD '@{upstream}' 2>/dev/null)
while IFS= read -r -d '' path; do
  [[ -n ${incoming[$path]+present} ]] || continue
  stash_paths+=("$path")
  blocked=$(non_directory_ancestor "$path")
  if [[ -n $blocked ]]; then
    mark_in_the_way "$blocked"
  elif [[ -d $primary/$path && ! -L $primary/$path ]]; then
    mark_in_the_way "$path"
  fi
done < <(g diff --name-only -z --no-renames --ignore-submodules=all HEAD 2>/dev/null)
while IFS= read -r -d '' path; do
  [[ -n ${incoming[$path]+present} ]] || continue
  staged_deletions+=("$path")
  if [[ -e $primary/$path || -L $primary/$path ]]; then
    mark_in_the_way "$path"
  fi
done < <(g diff --name-only -z --no-renames --cached --diff-filter=D --ignore-submodules=all HEAD 2>/dev/null)
while IFS= read -r -d '' path; do
  blocked=$(non_directory_ancestor "$path")
  if [[ -n $blocked ]]; then
    # A tracked file the update itself turns into a directory is Git's job.
    g cat-file -e "HEAD:$blocked" 2>/dev/null || mark_in_the_way "$blocked"
  elif [[ -e $primary/$path || -L $primary/$path ]]; then
    # So is a tracked directory the update turns into a file.
    g cat-file -e "HEAD:$path" 2>/dev/null || mark_in_the_way "$path"
  fi
done < <(g diff --name-only -z --no-renames --diff-filter=A HEAD '@{upstream}' 2>/dev/null)

if ((dry_run)); then
  detail="fast-forward $branch by $behind commit(s)"
  ((${#in_the_way[@]})) && detail+="; rename ${#in_the_way[@]} path(s) aside"
  ((${#stash_paths[@]})) && detail+="; stash ${#stash_paths[@]} tracked path(s)"
  for path in "${in_the_way[@]}"; do
    details+=("would rename $path")
  done
  for path in "${stash_paths[@]}"; do
    details+=("would stash $path")
  done
  finish PLANNED "$detail"
fi

note=
renamed=0
for path in "${in_the_way[@]}"; do
  [[ -e $primary/$path || -L $primary/$path ]] || continue
  if [[ -e $primary/$path$suffix || -L $primary/$path$suffix ]] ||
    ! mv -- "$primary/$path" "$primary/$path$suffix"; then
    finish FAILED "could not rename a path aside: $path$note"
  fi
  renamed=$((renamed + 1))
  details+=("renamed $path -> $path$suffix")
  note="; renamed $renamed path(s) to *$suffix"
done

stashed=0
if ((${#stash_paths[@]})); then
  stash_message="primary-sync ${suffix#.primary-sync-}: tracked edits set aside before fast-forward"
  stash_before=$(g rev-parse --quiet --verify refs/stash 2>/dev/null || true)
  # A stash pathspec only matches paths in the index, so a staged deletion
  # becomes an unstaged one first; the stash still records the deletion.
  if ((${#staged_deletions[@]})); then
    printf '%s\0' "${staged_deletions[@]}" |
      GIT_LITERAL_PATHSPECS=1 g reset --quiet --pathspec-from-file=- --pathspec-file-nul >/dev/null 2>&1
  fi
  if ! printf '%s\0' "${stash_paths[@]}" |
    GIT_LITERAL_PATHSPECS=1 g stash push --quiet -m "$stash_message" \
      --pathspec-from-file=- --pathspec-file-nul >/dev/null 2>&1; then
    finish FAILED "could not stash tracked edits$note"
  fi
  # Claim a stash entry (and later pop one) only when this run created it.
  stash_after=$(g rev-parse --quiet --verify refs/stash 2>/dev/null || true)
  if [[ -n $stash_after && $stash_after != "$stash_before" ]]; then
    stashed=1
    note+="; tracked edits in git stash '$stash_message'"
    for path in "${stash_paths[@]}"; do
      details+=("stashed $path")
    done
  fi
fi

# --no-overwrite-ignore refuses, instead of silently replacing, an ignored
# local file that an incoming commit tracks. Autostash is off so Git reports
# a blocker before moving HEAD instead of reapplying edits into conflicts.
if g -c merge.autoStash=false merge --ff-only --no-autostash --no-overwrite-ignore --quiet '@{upstream}' 2>/dev/null &&
  [[ $(g rev-parse HEAD) == $(g rev-parse '@{upstream}') ]]; then
  finish UPDATED "$branch by $behind commit(s)$note"
fi
if ((stashed)) && g stash pop --quiet >/dev/null 2>&1; then
  note=${note%%; tracked edits in git stash*}'; tracked edits restored'
  kept=()
  for line in "${details[@]}"; do
    [[ $line == stashed\ * ]] || kept+=("$line")
  done
  details=("${kept[@]}")
fi
finish FAILED "fast-forward failed$note"
