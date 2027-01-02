#!/usr/bin/env bash
# Fast-forward a repository's primary checkout to its remote default branch.
#
# A primary checkout is never an editing surface, so uncommitted edits found
# there do not keep it behind. Nor does the sync take them away: local files
# stay where they are. Where a local file stands in the way of an incoming
# change, only the index entry for that path is set to the incoming version,
# so Git has nothing to write there and cannot overwrite a save made at any
# moment. The file then shows as a local modification against the new HEAD,
# as it did against the old one.
#
# One writer at a time: the whole decision and fast-forward run under a lock
# in the repository's common Git directory, so two sessions cannot act on
# the same refusal.
set -uo pipefail

readonly program=repo-sync-primary
dry_run=0
lock_wait=120
target_checkout=

usage() {
  cat <<EOF
Usage: $program [--dry-run] [--lock-wait SECONDS] <checkout>
       $program --version

Fetch and fast-forward the primary checkout of the repository that contains
<checkout>. Prints one result line, "STATUS<TAB>primary path<TAB>detail",
followed by indented lines naming every local path it had to work around.

  UPDATED  HEAD and the index are at the remote default branch (exit 0)
  CURRENT  already there (exit 0)
  PLANNED  what --dry-run would do; no network, nothing changed (exit 0)
  SKIPPED  left as it is, by rule: not on origin's default branch, local
           commits on it, or a Git operation unfinished (exit 3)
  FAILED   could not fetch, lock or fast-forward; nothing changed (exit 1)

A file with local changes is never overwritten, and it stays where it is:

  kept     A local file or directory stands where an incoming commit changes
           or adds a path. It stays as it is, and the incoming version of
           that path is not checked out. "git status" shows the difference;
           "git diff" compares your version with the new HEAD. A file that
           was ignored before stays hidden from "git status" and "git add"
           (its index entry is marked skip-worktree and assume-unchanged).
           A tracked file that was deleted locally stays deleted when an
           incoming commit changes it.
  kept, now untracked
           An incoming commit deletes a file that has local changes. The
           file stays, untracked.
  saved    A staged version that differed from the file on disk existed only
           in the index. It is kept in the named ref with its mode; restore
           it in a feature worktree with
           "git restore --source=<ref> -- <path>".
  moved    Only when a kept file could not go back to its place because
           something new took it while the sync ran: it is under
           .git/primary-sync/ instead.

To take the incoming version of a kept path, run "git restore <path>" in a
checkout where the local version is no longer needed.

What this protects is every file that differs from the checkout's commit
when the sync begins, and every save to such a file while it runs. A file
with no local changes is replaced by Git's own checkout. A save written into
that file in the same moment is kept under .git/primary-sync/ and reported
as "moved"; a save that replaces the file in that moment, as most editors
do, is lost, as in any "git pull".

Options:
  --dry-run            Report the plan without contacting the remote.
  --lock-wait SECONDS  Wait this long for another sync of the same repository
                       (default: $lock_wait).
  --version            Print "$program <version>" and exit. Guidance that
                       needs a fix from a given release checks this first;
                       releases before 4.23.0 do not know the option.
  -h, --help           Show this help.
EOF
}

die() {
  printf '%s: %s\n' "$program" "$*" >&2
  exit 2
}

# The version of the package this script was installed from.
print_version() {
  local package version

  package=$(dirname -- "$(realpath -- "${BASH_SOURCE[0]}")")/../package.json
  version=$(sed -n 's/^  "version": "\([^"]*\)",\{0,1\}$/\1/p' "$package" 2>/dev/null | head -n 1)
  [[ -n $version ]] || die "cannot read the version from $package"
  printf '%s %s\n' "$program" "$version"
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
    --version)
      print_version
      exit 0
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*)
      die "unknown argument: $1"
      ;;
    *)
      [[ -z $target_checkout ]] || die 'exactly one checkout is required'
      target_checkout=$1
      shift
      ;;
  esac
done
[[ -n $target_checkout ]] || die 'a checkout is required'
command -v git >/dev/null 2>&1 || die 'git is required'
# A hook runs with its own repository in GIT_DIR and GIT_WORK_TREE, which
# would override the checkout named here. Scratch overrides are set per call.
if [[ -n ${!GIT_*} ]]; then
  while IFS= read -r git_env_var; do
    unset "$git_env_var"
  done < <(git rev-parse --local-env-vars)
fi
command -v flock >/dev/null 2>&1 || die 'flock is required'
git -C "$target_checkout" rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
  die "not inside a Git work tree: $target_checkout"

primary=
while IFS= read -r -d '' field; do
  if [[ $field == worktree\ * ]]; then
    primary=${field#worktree }
    break
  fi
done < <(git -C "$target_checkout" worktree list --porcelain -z 2>/dev/null)
[[ -n $primary && -d $primary ]] || die "cannot find the primary checkout of: $target_checkout"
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

# Git runs without the sync lock's descriptor, so a background process a hook
# starts cannot keep the lock after this command exits.
g() {
  git -C "$primary" "$@" 9>&-
}

git_dir=
common_dir=
is_bare=
if rev_info=$(g rev-parse --path-format=absolute --git-dir --git-common-dir --is-bare-repository 2>/dev/null); then
  { IFS= read -r git_dir; IFS= read -r common_dir; IFS= read -r is_bare; } <<<"$rev_info"
fi
if [[ -z $git_dir || -z $common_dir || $(realpath -m -- "$git_dir") != $(realpath -m -- "$common_dir") ]]; then
  finish SKIPPED 'not a primary checkout'
fi
[[ $is_bare == false ]] || finish SKIPPED 'bare repository'
git_dir=$(realpath -m -- "$git_dir")

if ((!dry_run)); then
  exec 9>"$common_dir/primary-sync.lock" || finish FAILED 'cannot open the sync lock'
  flock -w "$lock_wait" 9 || finish FAILED "another primary sync held the lock for ${lock_wait}s"
fi

# Read which branch is checked out and what it tracks.
read_branch() {
  local rev_out head_sym key val
  branch=
  upstream=
  remote=
  merge_ref=
  if rev_out=$(g rev-parse --symbolic-full-name HEAD --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null); then
    { IFS= read -r head_sym; IFS= read -r upstream; } <<<"$rev_out"
    if [[ $head_sym == refs/heads/* ]]; then
      branch=${head_sym#refs/heads/}
    fi
  else
    branch=$(g symbolic-ref --quiet --short HEAD 2>/dev/null || true)
    [[ -n $branch ]] || finish SKIPPED 'detached HEAD'
    upstream=$(g rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || true)
  fi
  [[ -n $branch ]] || finish SKIPPED 'detached HEAD'
  [[ -n $upstream ]] || finish SKIPPED 'current branch has no remote upstream'
  while IFS= read -r -d '' entry; do
    [[ $entry == *$'\n'* ]] || continue
    key=${entry%%$'\n'*}
    val=${entry#*$'\n'}
    if [[ $key == "branch.$branch.remote" ]]; then
      remote=$val
    elif [[ $key == "branch.$branch.merge" ]]; then
      merge_ref=$val
    fi
  done < <(g config --null --list 2>/dev/null)
  if [[ -z $remote || $remote == . || -z $merge_ref ]]; then
    finish SKIPPED 'current branch has no remote upstream'
  fi
  # The base branch is origin's. A branch that follows another remote, such
  # as a mirror, would be reported current while origin is ahead.
  [[ $remote == origin ]] || finish SKIPPED "current branch tracks $remote, not origin"
}

read_branch
if ((dry_run)); then
  default_ref=$(g symbolic-ref --quiet --short "refs/remotes/$remote/HEAD" 2>/dev/null || true)
  [[ -z $default_ref ]] || default_ref=refs/heads/${default_ref#"$remote/"}
else
  fetched_remote=$remote
  GIT_TERMINAL_PROMPT=0 g fetch --quiet "$remote" 2>/dev/null || finish FAILED "fetch from $remote failed"
  default_ref=$(GIT_TERMINAL_PROMPT=0 g ls-remote --symref "$remote" HEAD 2>/dev/null |
    awk '$1 == "ref:" && $3 == "HEAD" { print $2; exit }')
  # The network calls take time, and the checkout may have switched branches
  # meanwhile. Everything below is decided from what is checked out now.
  read_branch
  [[ $remote == "$fetched_remote" ]] ||
    finish FAILED "the checkout switched to a branch of $remote during the fetch"
fi
[[ -n $default_ref ]] || finish SKIPPED "cannot determine $remote default branch"
# The local branch must be the default branch itself, not another branch
# that happens to track it.
if [[ refs/heads/$branch != "$default_ref" || $merge_ref != "$default_ref" ||
  $upstream != "$remote/${default_ref#refs/heads/}" ]]; then
  finish SKIPPED "current branch is not $remote default (${default_ref#refs/heads/})"
fi

# Pin both ends. Every later step uses these commits, and the fast-forward
# only runs while the checkout is still on this branch at this commit.
base=
target=
if rev_ends=$(g rev-parse --quiet 'HEAD^{commit}' '@{upstream}^{commit}' 2>/dev/null); then
  { IFS= read -r base; IFS= read -r target; } <<<"$rev_ends"
fi
[[ -n $base && -n $target ]] || finish FAILED 'could not resolve HEAD and its upstream'
at_branch_commit() {
  local want_commit=$1 rev_head head_oid head_sym
  rev_head=$(g rev-parse HEAD --symbolic-full-name HEAD 2>/dev/null) || return 1
  { IFS= read -r head_oid; IFS= read -r head_sym; } <<<"$rev_head"
  [[ $head_sym == "refs/heads/$branch" && $head_oid == "$want_commit" ]]
}
unchanged() {
  at_branch_commit "$base"
}

counts=$(g rev-list --left-right --count "$base...$target" 2>/dev/null || true)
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
# that changing the index would disturb. Leave such a checkout alone. A
# multi-commit cherry-pick or revert stopped with --no-commit leaves only the
# sequencer directory.
markers=(MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG rebase-merge rebase-apply sequencer)
git_paths=()
mapfile -t git_paths < <(
  g rev-parse --path-format=absolute \
    --git-path MERGE_HEAD --git-path CHERRY_PICK_HEAD --git-path REVERT_HEAD \
    --git-path BISECT_LOG --git-path rebase-merge --git-path rebase-apply \
    --git-path sequencer --git-path index 2>/dev/null || true
)
for i in "${!markers[@]}"; do
  marker_path=${git_paths[$i]:-}
  if [[ -n $marker_path && -e $marker_path ]]; then
    finish SKIPPED "unfinished Git operation (${markers[$i]})"
  fi
done
[[ -z $(g ls-files --unmerged 2>/dev/null) ]] || finish SKIPPED 'unfinished Git operation (unmerged paths)'

# Paths come from Git objects, and a fetched tree is not verified. A path
# with an empty, ".", ".." or ".git" component would reach outside the work
# tree or into the Git directory when used as a file name. Git refuses to
# check such a path out; this command refuses the whole update.
unsafe_path() {
  local lower=${1,,}

  [[ -z $1 || $1 == /* || /$1/ == *//* || /$1/ == */./* || /$1/ == */../* || /$lower/ == */.git/* ]]
}

# What the incoming commits change: for each path, its "mode object" entry
# in HEAD and in the target commit (unset where the path does not exist).
incoming_paths=()
declare -A head_entry=()
declare -A target_entry=()
while IFS= read -r -d '' meta && IFS= read -r -d '' path; do
  unsafe_path "$path" && finish FAILED "the update holds a path Git will not check out: $path"
  read -r old_mode new_mode old_object new_object _ <<<"${meta#:}"
  incoming_paths+=("$path")
  [[ $old_mode == 000000 ]] || head_entry[$path]="$old_mode $old_object"
  [[ $new_mode == 000000 ]] || target_entry[$path]="$new_mode $new_object"
done < <(g diff --raw -z --no-renames --no-abbrev "$base" "$target" 2>/dev/null)
no_object=${base//?/0}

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

# Something exists at exactly this path: every directory above it is a real
# directory, not a symlink that could lead out of the work tree.
on_disk() {
  [[ (-e $primary/$1 || -L $primary/$1) && -z $(non_directory_ancestor "$1") ]]
}

# A directory holds local work when it has an untracked or ignored file, or
# a tracked file with staged or unstaged changes.
directory_has_local_work() {
  local hidden_path

  for hidden_path in "${!hidden[@]}"; do
    [[ $hidden_path != "$1"/* ]] || return 0
  done
  [[ -n $(GIT_LITERAL_PATHSPECS=1 g ls-files --others -- "$1/" 2>/dev/null | head -n 1) ]] && return 0
  GIT_LITERAL_PATHSPECS=1 g diff --quiet --no-ext-diff --ignore-submodules=all "$base" -- "$1/" 2>/dev/null || return 0
  GIT_LITERAL_PATHSPECS=1 g diff --cached --quiet --no-ext-diff --ignore-submodules=all "$base" -- "$1/" 2>/dev/null || return 0
  return 1
}

index_file=${git_paths[7]:-}
[[ -n $index_file ]] || index_file=$(g rev-parse --path-format=absolute --git-path index 2>/dev/null || true)
[[ -n $index_file && -f $index_file ]] || finish FAILED 'could not find the index'

# Load "mode object" for every stage-0 entry of an index file into the named
# associative array, and note the entries Git is told not to compare with the
# work tree: skip-worktree (S), assume-unchanged (h) or both (s).
read_index() {
  local -n entries=$1
  local file=$2
  local line meta tag mode object stage

  entries=()
  while IFS= read -r -d '' line; do
    meta=${line%%$'\t'*}
    read -r tag mode object stage <<<"$meta"
    [[ $stage == 0 ]] || continue
    entries[${line#*$'\t'}]="$mode $object"
    [[ $1 != index_entry || $tag != [Ssh] ]] || hidden[${line#*$'\t'}]=$tag
  done < <(GIT_INDEX_FILE=$file g ls-files -v --stage -z 2>/dev/null)
}

declare -A index_entry=()   # the index as it is
declare -A planned_entry=() # the index once the plan is applied
declare -A hidden=()        # entries Git does not compare with the work tree
declare -A dirty_index=()   # work tree differs from the index
declare -A dirty_head=()    # work tree differs from HEAD
declare -A staged=()        # index differs from HEAD
plan=()                     # index records to write: "mode object<TAB>path"
changed=()                  # paths whose index entry the plan changes
kept=()                     # local paths that stay in place of the update
hide=()                     # kept paths that were ignored before
gone=()                     # tracked files deleted locally, which stay deleted
saved_staged=()             # staged versions that exist nowhere on disk
vacate=()                   # paths that must be absent while Git merges
declare -A kept_seen=()
declare -A stale=()         # vacated paths identical to HEAD: not put back

keep() {
  [[ -n ${kept_seen[$1]+present} ]] && return
  kept_seen[$1]=1
  kept+=("$1")
}

# Git's fast-forward is a two-way merge of the index from HEAD to the target.
# For each path it either leaves the index entry alone (it already equals
# the target's), or needs entry, HEAD and work tree to agree before it writes
# the target's version. Wherever they do not agree, this sets the index entry
# to the target's version in advance. Git then keeps that entry and never
# touches the path in the work tree, whatever is there and whenever it is
# saved. A path the target deletes cannot be kept that way: Git requires it
# to be gone, so whatever is there is moved out for the merge and put back.
analyze() {
  local path p head_now target_now index_now ancestor conflict dirty_head_loaded=0

  hidden=()
  read_index index_entry "$index_file"
  dirty_index=()
  dirty_head=()
  staged=()
  while IFS= read -r -d '' path; do
    dirty_index[$path]=1
  done < <(g diff --name-only -z --no-renames --no-ext-diff --ignore-submodules=all 2>/dev/null)

  plan=()
  kept=()
  kept_seen=()
  hide=()
  gone=()
  for path in "${incoming_paths[@]}"; do
    head_now=${head_entry[$path]-}
    target_now=${target_entry[$path]-}
    index_now=${index_entry[$path]-}
    [[ $index_now == "$target_now" ]] && continue
    ancestor=$(non_directory_ancestor "$path")
    conflict=0
    if [[ $index_now != "$head_now" ]]; then
      # A staged change. If the file on disk still matches HEAD, the staged
      # version is the only local change: reset the entry, and Git updates
      # the file as usual.
      if ((!dirty_head_loaded)); then
        while IFS= read -r -d '' p; do
          dirty_head[$p]=1
        done < <(g diff --name-only -z --no-renames --no-ext-diff --ignore-submodules=all "$base" 2>/dev/null)
        dirty_head_loaded=1
      fi
      if [[ -n $head_now && -z ${dirty_head[$path]+present} && -z ${hidden[$path]+present} ]] && on_disk "$path"; then
        plan+=("$head_now"$'\t'"$path")
        continue
      fi
      conflict=1
    elif [[ -n $target_now && -n $head_now ]]; then
      # Changed by the update. A file deleted locally is a local change too:
      # it stays deleted. An entry Git does not compare with the work tree,
      # such as one outside a sparse checkout, is absent by design.
      if on_disk "$path"; then
        [[ -n ${dirty_index[$path]+present} || -n ${hidden[$path]+present} ]] && conflict=1
      elif [[ -n $ancestor || -z ${hidden[$path]+present} ]]; then
        conflict=1
      fi
    elif [[ -n $target_now ]]; then
      # Added by the update. A directory that holds only clean tracked files
      # the update removes, or a clean tracked file where the update needs a
      # directory, is Git's to replace.
      if on_disk "$path"; then
        if [[ -d $primary/$path && ! -L $primary/$path ]]; then
          directory_has_local_work "$path" && conflict=1
        else
          conflict=1
        fi
      elif [[ -n $ancestor ]]; then
        if [[ -z ${head_entry[$ancestor]-} || -n ${target_entry[$ancestor]-} ||
          ${index_entry[$ancestor]-} != "${head_entry[$ancestor]}" || -n ${dirty_index[$ancestor]+present} ]]; then
          conflict=1
        fi
      fi
    else
      # Deleted by the update.
      if on_disk "$path" && [[ -n ${dirty_index[$path]+present} || -n ${hidden[$path]+present} ]]; then
        conflict=1
      fi
    fi
    ((conflict)) || continue
    if [[ -n $target_now ]]; then
      plan+=("$target_now"$'\t'"$path")
      if on_disk "$path"; then
        keep "$path"
        # A file Git ignored must not become one "git add" picks up.
        if [[ -z $index_now ]] && g check-ignore -q -- "./$path" 2>/dev/null; then
          hide+=("$path")
        elif [[ -n ${hidden[$path]+present} ]]; then
          hide+=("$path")
        fi
      elif [[ -n $ancestor ]]; then
        keep "$ancestor"
      elif [[ -n $head_now ]]; then
        gone+=("$path")
      fi
    elif [[ -n $index_now ]]; then
      plan+=("0 $no_object"$'\t'"$path")
    fi
  done

  # Apply the plan to a copy of the index to learn exactly what it changes.
  changed=()
  saved_staged=()
  planned_entry=()
  if ((${#plan[@]})); then
    local copy
    while IFS= read -r -d '' path; do
      staged[$path]=1
    done < <(g diff --cached --name-only -z --no-renames --no-ext-diff --ignore-submodules=all "$base" 2>/dev/null)
    copy=$(mktemp "$common_dir/primary-sync-index.XXXXXX") || finish FAILED 'could not copy the index'
    if ! cp -- "$index_file" "$copy" ||
      ! printf '%s\0' "${plan[@]}" |
        GIT_INDEX_FILE=$copy g update-index --add --replace -z --index-info >/dev/null 2>&1; then
      rm -f -- "$copy" "$copy.lock"
      finish FAILED 'could not plan the index update'
    fi
    read_index planned_entry "$copy"
    rm -f -- "$copy" "$copy.lock"
    for path in "${!index_entry[@]}"; do
      [[ ${planned_entry[$path]-} == "${index_entry[$path]}" ]] && continue
      changed+=("$path")
      # A staged version that is not the file on disk exists only here.
      if [[ -n ${staged[$path]+present} ]] &&
        { [[ -n ${dirty_index[$path]+present} || -n ${hidden[$path]+present} ]] || ! on_disk "$path"; }; then
        saved_staged+=("$path")
      fi
    done
    for path in "${!planned_entry[@]}"; do
      [[ -n ${index_entry[$path]+present} ]] || changed+=("$path")
    done
  else
    for path in "${!index_entry[@]}"; do
      planned_entry[$path]=${index_entry[$path]}
    done
  fi

  # A path the update deletes that will have no index entry must be absent
  # when Git merges.
  vacate=()
  stale=()
  for path in "${incoming_paths[@]}"; do
    [[ -z ${target_entry[$path]-} && -z ${planned_entry[$path]-} ]] || continue
    on_disk "$path" || continue
    vacate+=("$path")
    if [[ ${index_entry[$path]-} == "${head_entry[$path]-}" && -z ${dirty_index[$path]+present} && -z ${hidden[$path]+present} ]]; then
      stale[$path]=1
    fi
  done
}

analyze
if ((dry_run)); then
  for path in "${kept[@]}"; do
    details+=("would keep $path (local version stays; the update's version is not checked out)")
  done
  for path in "${gone[@]}"; do
    details+=("would keep $path (deleted locally; it stays deleted)")
  done
  for path in "${vacate[@]}"; do
    [[ -n ${stale[$path]+present} ]] || details+=("would keep $path (deleted by the update; it stays, untracked)")
  done
  for path in "${saved_staged[@]}"; do
    details+=("would save the staged version of $path in a ref")
  done
  detail="fast-forward $branch by $behind commit(s)"
  ((${#kept[@]})) && detail+="; keep ${#kept[@]} local path(s) in place"
  ((${#gone[@]})) && detail+="; leave ${#gone[@]} local deletion(s)"
  finish PLANNED "$detail"
fi

stamp=$(date -u +%Y%m%dT%H%M%SZ)
aside_parent=$common_dir/primary-sync
aside_root=
saved_ref=
leftovers=()
vacated_paths=()
vacated_asides=()
merge_error=

# The set-aside tree is owner-only from the top, so a file that sat in a
# private directory is not readable by others while it is there.
new_aside_root() {
  local serial=1

  mkdir -p -- "$aside_parent" && chmod 700 -- "$aside_parent" || return 1
  aside_root=$aside_parent/$stamp
  until mkdir -- "$aside_root" 2>/dev/null; do
    serial=$((serial + 1))
    ((serial <= 1000)) || return 1
    aside_root=$aside_parent/$stamp-$serial
  done
}

# Tell Git not to compare these entries with the work tree, so it neither
# reports nor stages what is on disk there. Skip-worktree does that in a full
# checkout. A sparse checkout clears it from a file that is present, so
# assume-unchanged is set as well; Git still refuses to overwrite such a file.
hide_paths() {
  printf '%s\0' "$@" | g update-index --skip-worktree -z --stdin >/dev/null 2>&1
  printf '%s\0' "$@" | g update-index --assume-unchanged -z --stdin >/dev/null 2>&1
}

# The file at a location holds exactly what Git checks out for an entry
# ("mode object") at the given path: the same executable bit and the same
# bytes after Git's own conversion, not merely content that would be stored
# as the same object.
holds_checkout_of() {
  local path=$1 file=$2 mode=${3%% *} object=${3#* }

  case $mode in
    120000)
      [[ -L $file && $(readlink -- "$file") == "$(g cat-file blob "$object" 2>/dev/null)" ]]
      ;;
    100644 | 100755)
      [[ -f $file && ! -L $file ]] || return 1
      # The executable bit is part of what Git checks out.
      if [[ -x $file ]]; then [[ $mode == 100755 ]]; else [[ $mode == 100644 ]]; fi || return 1
      g cat-file --filters --path="$path" "$object" 2>/dev/null | cmp -s - "$file"
      [[ ${PIPESTATUS[0]} -eq 0 && ${PIPESTATUS[1]} -eq 0 ]]
      ;;
    *) return 1 ;;
  esac
}

# Git writes the files nobody changed. Before it does, each one gets a second
# name (a hard link) under the Git directory, so the exact file survives
# whatever Git does to the path:
# - Git can fail part-way through its checkout, for example when a required
#   filter fails on one file after others were replaced. The files are then
#   put back under their own names, without running any filter.
# - A save written into one of these files while Git is replacing it lands in
#   the linked file, which is then kept and reported.
git_writes=()               # paths Git itself writes or deletes in the merge
merge_ran=0                 # Git's merge was started in this attempt
declare -A present_before=()
declare -A snapshot_stat=() # size and modification time of each linked file
snapshot_root=

same_file() {
  [[ $(stat -c %d:%i -- "$1" 2>/dev/null) == "$(stat -c %d:%i -- "$2" 2>/dev/null)" ]]
}

read_snapshot_stat() {
  local -n stats=$1
  local line

  stats=()
  [[ -n $snapshot_root && -d $snapshot_root ]] || return 0
  while IFS= read -r -d '' line; do
    stats[${line#*$'\t'}]=${line%%$'\t'*}
  done < <(find "$snapshot_root" -type f -printf '%s %T@\t%P\0' 2>/dev/null)
}

take_snapshot() {
  local path files=()

  snapshot_root=
  snapshot_stat=()
  for path in "${!present_before[@]}"; do
    [[ ${present_before[$path]} != file ]] || files+=("$path")
  done
  ((${#files[@]})) || return 0
  [[ -n $aside_root ]] || new_aside_root || return 1
  snapshot_root=$aside_root/unchanged
  mkdir -- "$snapshot_root" || return 1
  # Where a link cannot be made (another filesystem, a file owned by someone
  # else), that file simply has no second name.
  printf '%s\0' "${files[@]}" |
    (cd "$primary" && xargs -0 -r cp -Pl --parents -t "$snapshot_root" --) >/dev/null 2>&1
  read_snapshot_stat snapshot_stat
  return 0
}

# Drop the linked files, except one that was written to since it was linked.
drop_snapshot() {
  local reason=${1:-saved to while Git was replacing the file}
  local path unchanged_links=()
  local -A now=()

  [[ -n $snapshot_root ]] || return 0
  read_snapshot_stat now
  for path in "${!now[@]}"; do
    if [[ ${now[$path]} != "${snapshot_stat[$path]-}" ]]; then
      leftovers+=("moved $path -> $snapshot_root/$path ($reason)")
    else
      unchanged_links+=("$path")
    fi
  done
  ((${#unchanged_links[@]} == 0)) ||
    printf '%s\0' "${unchanged_links[@]}" | (cd "$snapshot_root" && xargs -0 -r rm -f --)
  find "$snapshot_root" -type l -delete 2>/dev/null
  snapshot_root=
}

# The update puts files beneath this path, so Git makes a directory there.
git_made_directory() {
  local incoming

  for incoming in "${git_writes[@]}"; do
    [[ $incoming != "$1"/* || -z ${target_entry[$incoming]-} ]] || return 0
  done
  return 1
}

# After a failed merge, with HEAD and the index where they were: put back
# each file Git already replaced or removed. What Git wrote is removed only
# while it still holds exactly that: it is taken out of the way first and
# checked again, and nothing is written over a file that is there.
restore_partial() {
  local path target_now head_now file link aside failed=()
  local -A settled=()

  # First take away what Git wrote, everywhere, so that a file Git replaced
  # with a directory, or a directory it replaced with a file, has its place
  # back before anything is restored.
  for path in "${git_writes[@]}"; do
    on_disk "$path" || continue
    target_now=${target_entry[$path]-}
    head_now=${head_entry[$path]-}
    file=$primary/$path
    link=
    [[ -z $snapshot_root ]] || link=$snapshot_root/$path
    if [[ -n $link && (-e $link || -L $link) ]] && same_file "$link" "$file"; then
      rm -f -- "$link" # Git never got to this one.
      settled[$path]=1
      continue
    fi
    [[ -n $target_now && $target_now != "$head_now" ]] || continue
    holds_checkout_of "$path" "$file" "$target_now" || continue
    if [[ -z $aside_root ]] && ! new_aside_root; then
      failed+=("$path")
      settled[$path]=1
      continue
    fi
    aside=$aside_root/partial/$path
    if ! mkdir -p -- "$(dirname -- "$aside")" || ! mv -- "$file" "$aside"; then
      failed+=("$path")
      settled[$path]=1
      continue
    fi
    if ! holds_checkout_of "$path" "$aside" "$target_now"; then
      # Saved to between the two checks: it is somebody's work.
      mv -n -- "$aside" "$file" 2>/dev/null && [[ ! -e $aside && ! -L $aside ]] ||
        leftovers+=("moved $path -> $aside (saved to while a failed sync was undone)")
      settled[$path]=1
      continue
    fi
    rm -f -- "$aside"
  done
  # Then put back each file that was there.
  for path in "${git_writes[@]}"; do
    [[ ${present_before[$path]-} == file && -z ${settled[$path]+present} ]] || continue
    file=$primary/$path
    link=
    [[ -z $snapshot_root ]] || link=$snapshot_root/$path
    [[ -n $link && (-e $link || -L $link) ]] || link=
    # Something that is not a directory now stands where one of the file's
    # directories was, perhaps a symlink leading elsewhere. Nothing is
    # removed or written through it: the linked file is kept and reported.
    if [[ -n $(non_directory_ancestor "$path") ]]; then
      if [[ -n $link ]] && mkdir -p -- "$(dirname -- "$aside_root/blocked/$path")" 2>/dev/null &&
        mv -n -- "$link" "$aside_root/blocked/$path" 2>/dev/null; then
        leftovers+=("moved $path -> $aside_root/blocked/$path (its directory was replaced during the sync)")
      else
        failed+=("$path")
      fi
      continue
    fi
    # A directory Git made in the file's place, empty now that its files
    # are gone.
    if [[ -d $file && ! -L $file ]] && git_made_directory "$path"; then
      find "$file" -depth -type d -empty -delete 2>/dev/null
    fi
    if ! on_disk "$path"; then
      if [[ -n $link ]]; then
        mkdir -p -- "$(dirname -- "$file")" 2>/dev/null
        mv -n -- "$link" "$file" 2>/dev/null
      elif [[ -n ${head_entry[$path]-} ]]; then
        printf '%s\0' "$path" | g checkout-index -z --stdin >/dev/null 2>&1
      fi
    fi
    on_disk "$path" || failed+=("$path")
  done
  git_writes=()
  # Anything still linked belongs to a path that now holds something else.
  # It is HEAD's version, which Git has, unless it was written to.
  drop_snapshot 'saved to while a failed sync was undone'
  ((${#failed[@]} == 0)) || merge_error+="; could not put back ${#failed[@]} file(s) Git had already replaced: ${failed[*]}"
}

# Keep staged versions that exist nowhere else as a commit under
# refs/primary-sync/, with their modes and types.
save_staged() {
  local scratch tree commit path serial=1

  scratch=$(mktemp -u "$common_dir/primary-sync-index.XXXXXX") || return 1
  for path in "${saved_staged[@]}"; do
    printf '%s\t%s\0' "${index_entry[$path]}" "$path"
  done | GIT_INDEX_FILE=$scratch g update-index --add -z --index-info >/dev/null 2>&1 &&
    tree=$(GIT_INDEX_FILE=$scratch g write-tree 2>/dev/null)
  rm -f -- "$scratch" "$scratch.lock"
  [[ -n ${tree-} ]] || return 1
  commit=$(GIT_AUTHOR_NAME=$program GIT_AUTHOR_EMAIL=$program@localhost \
    GIT_COMMITTER_NAME=$program GIT_COMMITTER_EMAIL=$program@localhost \
    g commit-tree "$tree" -p "$base" -m "primary-sync $stamp: staged versions replaced by a fast-forward" 2>/dev/null) || return 1
  saved_ref=refs/primary-sync/$stamp
  until g update-ref "$saved_ref" "$commit" '' 2>/dev/null; do
    serial=$((serial + 1))
    ((serial <= 1000)) || return 1
    saved_ref=refs/primary-sync/$stamp-$serial
  done
}

# A file that was hidden from Git and is now untracked would be picked up by
# "git add". Ignore it through the repository's own exclude file. Fails when
# an ignore rule in the tree overrides that.
keep_ignored() {
  local path=$1
  local pattern exclude=$common_dir/info/exclude

  g check-ignore -q -- "./$path" 2>/dev/null && return 0
  [[ $path != *$'\n'* ]] || return 1
  pattern=${path//\\/\\\\}
  pattern=${pattern//\*/\\*}
  pattern=${pattern//\?/\\?}
  pattern=${pattern//\[/\\[}
  pattern=${pattern// /\\ }
  mkdir -p -- "$common_dir/info" || return 1
  [[ ! -s $exclude || -z $(tail -c 1 -- "$exclude") ]] || printf '\n' >>"$exclude" || return 1
  printf '/%s\n' "$pattern" >>"$exclude" || return 1
  g check-ignore -q -- "./$path" 2>/dev/null
}

# Put vacated paths back where they were. One that is identical to HEAD's
# version and was deleted by the update is dropped instead when asked to.
# One whose place was taken meanwhile stays under the Git directory.
restore_vacated() {
  local drop_stale=$1
  local i path aside

  for i in "${!vacated_paths[@]}"; do
    path=${vacated_paths[$i]}
    aside=${vacated_asides[$i]}
    [[ -e $aside || -L $aside ]] || continue
    if ((drop_stale)) && [[ -n ${stale[$path]+present} && -f $aside && ! -L $aside &&
      "$(g hash-object --path="$path" -- "$aside" 2>/dev/null)" == "${head_entry[$path]#* }" ]]; then
      rm -f -- "$aside"
      continue
    fi
    if [[ ! -e $primary/$path && ! -L $primary/$path && -z $(non_directory_ancestor "$path") ]] &&
      mkdir -p -- "$(dirname -- "$primary/$path")" 2>/dev/null &&
      mv -n -- "$aside" "$primary/$path" 2>/dev/null && [[ ! -e $aside && ! -L $aside ]]; then
      if ((drop_stale)); then
        if [[ -n ${hidden[$path]+present} ]] && ! keep_ignored "$path"; then
          details+=("kept $path (deleted by the update; it stays, untracked, and \"git add\" would now pick it up)")
        else
          details+=("kept $path (deleted by the update; it stays, untracked)")
        fi
      fi
    else
      leftovers+=("moved $path -> $aside (something else took its place during the sync)")
    fi
  done
  vacated_paths=()
  vacated_asides=()
  if [[ -n $aside_root ]]; then
    find "$aside_root" -depth -type d -empty -delete 2>/dev/null
    rmdir -- "$aside_parent" 2>/dev/null
    aside_root=
  fi
  return 0
}

# Undo an attempt: the index entries, the saved ref and the vacated paths.
undo_attempt() {
  local path

  # A merge that ran and failed may have replaced some files: put them back
  # first, while the index still holds the plan (it has HEAD's version of
  # each file Git was writing, for one that has to come from the index).
  # An attempt that never reached the merge, or a checkout that is now on
  # another branch or commit, has nothing of Git's to undo: only the linked
  # files are released.
  if ((merge_ran)) && unchanged; then
    restore_partial
  else
    git_writes=()
    drop_snapshot 'saved to during the sync'
  fi
  merge_ran=0
  if ((${#changed[@]})); then
    for path in "${changed[@]}"; do
      if [[ -n ${index_entry[$path]+present} ]]; then
        printf '%s\t%s\0' "${index_entry[$path]}" "$path"
      else
        printf '0 %s\t%s\0' "$no_object" "$path"
      fi
    done | g update-index --add --replace -z --index-info >/dev/null 2>&1
  fi
  for path in "${!hidden[@]}"; do
    [[ ${hidden[$path]} == h ]] || printf '%s\0' "$path"
  done | g update-index --skip-worktree -z --stdin >/dev/null 2>&1
  for path in "${!hidden[@]}"; do
    [[ ${hidden[$path]} == S ]] || printf '%s\0' "$path"
  done | g update-index --assume-unchanged -z --stdin >/dev/null 2>&1
  if [[ -n $saved_ref ]]; then
    g update-ref -d "$saved_ref" >/dev/null 2>&1
    saved_ref=
  fi
  restore_vacated 0
}

# One attempt. Returns 0 once HEAD is at the target.
attempt_sync() {
  local path aside resolved merge_log merged

  details=()
  vacated_paths=()
  vacated_asides=()
  saved_ref=
  merge_ran=0
  if ((${#saved_staged[@]})); then
    save_staged || {
      saved_ref=
      merge_error='could not save staged versions'
      return 1
    }
  fi
  for path in "${vacate[@]}"; do
    # Resolve the parent only: the final component is moved by name, so a
    # symlink there is moved, not followed.
    resolved=$(realpath -m -- "$(dirname -- "$primary/$path")")/$(basename -- "$path")
    if [[ $resolved != "$primary"/* || $resolved == "$git_dir" || $resolved == "$git_dir"/* ]]; then
      merge_error="refusing to move a path outside the work tree: $path"
      undo_attempt
      return 1
    fi
    # Moving a directory that holds another repository or a linked worktree
    # would break it.
    if [[ -d $primary/$path && ! -L $primary/$path &&
      -n $(find "$primary/$path" -name .git -print -quit 2>/dev/null) ]]; then
      merge_error="a directory the update deletes holds another Git checkout: $path"
      undo_attempt
      return 1
    fi
    if [[ -z $aside_root ]] && ! new_aside_root; then
      merge_error="could not create a directory under $aside_parent"
      undo_attempt
      return 1
    fi
    aside=$aside_root/files/$path
    if ! mkdir -p -- "$(dirname -- "$aside")" || ! mv -- "$primary/$path" "$aside"; then
      merge_error="could not move a path out of the way: $path"
      undo_attempt
      return 1
    fi
    vacated_paths+=("$path")
    vacated_asides+=("$aside")
  done
  if ((${#plan[@]})) && ! printf '%s\0' "${plan[@]}" |
    g update-index --add --replace -z --index-info >/dev/null 2>&1; then
    merge_error='could not update the index'
    undo_attempt
    return 1
  fi
  # Before the merge, so a hook that stages everything cannot pick up a
  # private file in between.
  ((${#hide[@]} == 0)) || hide_paths "${hide[@]}"
  git_writes=()
  present_before=()
  for path in "${incoming_paths[@]}"; do
    [[ ${planned_entry[$path]-} != "${target_entry[$path]-}" ]] || continue
    git_writes+=("$path")
    on_disk "$path" || continue
    if [[ -d $primary/$path && ! -L $primary/$path ]]; then
      present_before[$path]=directory
    else
      present_before[$path]=file
    fi
  done
  if ! take_snapshot; then
    merge_error="could not create a directory under $aside_parent"
    undo_attempt
    return 1
  fi

  # --no-overwrite-ignore refuses, instead of silently replacing, an ignored
  # local file that an incoming commit tracks. Autostash is off so Git
  # reports a blocker before moving HEAD instead of reapplying edits into
  # conflicts.
  if ! unchanged; then
    merge_error='the checkout changed branch or commit during the sync'
    undo_attempt
    return 1
  fi
  # Git's messages go to a file, not a pipe: a background process started by
  # a hook would hold a pipe open and keep this command waiting for it.
  merge_log=$(mktemp "$common_dir/primary-sync-merge.XXXXXX") || merge_log=/dev/null
  merged=0
  merge_ran=1
  g -c merge.autoStash=false merge --ff-only --no-autostash --no-overwrite-ignore --quiet "$target" \
    </dev/null >/dev/null 2>"$merge_log" && merged=1
  merge_error=
  [[ $merge_log == /dev/null ]] || {
    IFS= read -r merge_error <"$merge_log"
    rm -f -- "$merge_log"
  }
  if ((merged)) && at_branch_commit "$target"; then
    for path in "${kept[@]}"; do
      details+=("kept $path (local version stays; the update's version is not checked out)")
    done
    for path in "${gone[@]}"; do
      details+=("kept $path (deleted locally; it stays deleted)")
    done
    drop_snapshot
    restore_vacated 1
    for path in "${saved_staged[@]}"; do
      details+=("saved the staged version of $path in $saved_ref")
    done
    return 0
  fi
  undo_attempt
  return 1
}

signature=
for attempt in 1 2 3 4 5; do
  unchanged || finish FAILED 'the checkout changed branch or commit during the sync'
  if attempt_sync; then
    note=
    ((${#kept[@]})) && note+="; kept ${#kept[@]} local path(s) in place"
    ((${#gone[@]})) && note+="; left ${#gone[@]} local deletion(s)"
    [[ -n $saved_ref ]] && note+="; staged versions saved in $saved_ref"
    ((${#leftovers[@]})) && note+="; ${#leftovers[@]} path(s) moved under $aside_parent"
    details+=("${leftovers[@]}")
    finish UPDATED "$branch by $behind commit(s)$note"
  fi
  # Something changed between the plan and the merge, such as a file saved
  # into a path that had to be absent. Plan again; give up when the plan no
  # longer changes.
  analyze
  next_signature=$(printf '%s\0' "${plan[@]}" -- "${vacate[@]}" | cksum)
  [[ $next_signature != "$signature" ]] || break
  signature=$next_signature
done

details=("${leftovers[@]}")
finish FAILED "fast-forward failed: ${merge_error:-unknown error}"
