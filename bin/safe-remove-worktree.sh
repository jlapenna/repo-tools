#!/bin/bash
# Safety-checked git worktree removal.
#
# Refuses to remove a worktree that either (a) has a live process with cwd
# inside it, or (b) has uncommitted changes — both are common signs of a
# still-in-use or crashed-but-unmerged session, not garbage. Override only
# after you've personally reviewed what it would refuse to remove.
#
# Usage: safe-remove-worktree.sh <worktree-path> [--git-dir <owner>] [--force-anyway] [--discard-changes] [--dry-run]
#
# --discard-changes waives only the uncommitted-change refusal. Pass it only for
# a checkout whose exact head is verified landed (remove-landed-worktree.sh).
set -euo pipefail
WT="${1:?usage: safe-remove-worktree.sh <worktree-path> [--git-dir <owner>] [--force-anyway] [--discard-changes] [--dry-run]}"
shift
FORCE_ANYWAY=false
DISCARD_CHANGES=false
DRY_RUN=false
OWNER=""
VERIFIED_SNAPSHOT=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --force-anyway) FORCE_ANYWAY=true ;;
    --discard-changes) DISCARD_CHANGES=true ;;
    --dry-run) DRY_RUN=true ;;
    --verified-snapshot)
      [ "$#" -ge 2 ] || exit 64
      VERIFIED_SNAPSHOT="$2"; shift ;;
    --git-dir)
      [ "$#" -ge 2 ] || {
        echo "--git-dir requires an owning checkout or Git directory" >&2
        exit 64
      }
      OWNER="$2"
      shift
      ;;
    *)
      echo "unknown option: $1" >&2
      exit 64
      ;;
  esac
  shift
done
if [[ -n $VERIFIED_SNAPSHOT ]]; then
  [[ $FORCE_ANYWAY == false ]] || { echo 'verified snapshots cannot waive live-process guards' >&2; exit 64; }
  export GIT_OPTIONAL_LOCKS=0
fi

# Live-process check. Every process whose cwd is under the target is either
# part of the caller's own session or foreign; only foreign occupants refuse.
#
# Own session = the outermost ancestor of this script — within the same
# process session id, so a tmux server or init started elsewhere is never a
# candidate — whose cwd is inside the target, plus every descendant of that
# ancestor. Agent sessions (tmux launcher shell -> claude/codex -> MCP
# servers -> tool shell) are launched with cwd inside their worktree; without
# this distinction the guard always found the caller itself and refused every
# documented teardown.
report_live_processes() {
  local target="$1"
  local -A ppid_of=() sid_of=() hit_set=()
  local pid_dir pid ppid sid cur link cmd label line ancestor i
  local own_root="" own_root_cmd="" own_hits=0 foreign_hits=0 saw_self=false scan_complete=false
  local own_lines=() foreign_lines=() cwd_links=() ancestors=() hit_pids=() hit_links=() hit_dirs=()

  while IFS=' ' read -r pid ppid sid; do
    ppid_of[$pid]=$ppid
    sid_of[$pid]=$sid
  done < <(awk '
    BEGIN {
      for (k = 1; k < ARGC; k++) {
        f = ARGV[k]
        if ((getline line < f) <= 0) { close(f); continue }
        close(f)
        p = f
        sub(/\/stat$/, "", p)
        sub(/^.*\//, "", p)
        r = line
        sub(/^.*\) /, "", r)
        if (r == line) continue
        n = split(r, a, " ")
        if (n >= 4) print p, a[2], a[4]
      }
      exit
    }
  ' /proc/[0-9]*/stat 2>/dev/null)

  local my_sid="${sid_of[$$]:-}"
  cur="$$"
  while [ -n "$cur" ] && [ "$cur" -gt 1 ]; do
    [ "${sid_of[$cur]:-}" = "$my_sid" ] || break
    ancestors+=("$cur")
    cur="${ppid_of[$cur]:-}"
  done

  # One find reads every cwd link: a readlink per process took most of the
  # run time on a busy host. A process that exits meanwhile, or whose link is
  # unreadable, yields no usable link.
  # List the processes first, so that the scan's own helper is not among them.
  cwd_links=(/proc/[0-9]*/cwd)
  # "/" comes last and marks a scan that was not cut short.
  while IFS= read -r -d '' pid_dir && IFS= read -r -d '' link; do
    if [ "$pid_dir" = / ]; then
      scan_complete="$saw_self"
      continue
    fi
    pid_dir="${pid_dir%/cwd}"
    pid="${pid_dir#/proc/}"
    [ "$pid" != "$$" ] || saw_self=true
    case "$link" in
      "$target" | "$target"/*) ;;
      *) continue ;;
    esac
    hit_pids+=("$pid")
    hit_links+=("$link")
    hit_dirs+=("$pid_dir")
    hit_set[$pid]=1
  done < <(find "${cwd_links[@]}" / -maxdepth 0 -printf '%p\0%l\0' 2>/dev/null)
  if [ "$scan_complete" != true ]; then
    echo "REFUSING: could not read which processes are live." >&2
    exit 2
  fi

  for ancestor in "${ancestors[@]}"; do
    if [ -n "${hit_set[$ancestor]:-}" ]; then
      own_root="$ancestor"
    fi
  done
  if [ -n "$own_root" ]; then
    if [[ -n $VERIFIED_SNAPSHOT ]]; then
      IFS= read -r own_root_cmd 2>/dev/null < "/proc/$own_root/comm" || own_root_cmd="?"
    else
      own_root_cmd=$(tr '\0' ' ' < "/proc/$own_root/cmdline" 2>/dev/null || echo "?")
    fi
  fi

  for i in "${!hit_pids[@]}"; do
    pid="${hit_pids[$i]}"
    link="${hit_links[$i]}"
    pid_dir="${hit_dirs[$i]}"
    if [[ -n $VERIFIED_SNAPSHOT ]]; then
      IFS= read -r cmd 2>/dev/null < "$pid_dir/comm" || cmd="?"
    else
      cmd=$(tr '\0' ' ' < "$pid_dir/cmdline" 2>/dev/null || echo "?")
    fi
    label=foreign
    if [ -n "$own_root" ]; then
      cur="$pid"
      while [ -n "$cur" ] && [ "$cur" -gt 1 ]; do
        if [ "$cur" = "$own_root" ]; then
          label=own
          break
        fi
        cur="${ppid_of[$cur]:-}"
      done
    fi
    if [ "$label" = own ]; then
      own_lines+=("$pid  $link  $cmd")
      own_hits=$((own_hits + 1))
    else
      foreign_lines+=("$pid  $link  $cmd")
      foreign_hits=$((foreign_hits + 1))
    fi
  done

  echo "== live processes with cwd under $target =="
  if [ -n "$own_root" ]; then
    echo "  own session (ignored): $own_hits  (root pid $own_root: $own_root_cmd)"
    if [ "${#own_lines[@]}" -gt 0 ]; then
      for line in "${own_lines[@]}"; do echo "    $line"; done
    fi
  fi
  echo "  foreign: $foreign_hits"
  if [ "${#foreign_lines[@]}" -gt 0 ]; then
    for line in "${foreign_lines[@]}"; do echo "    $line"; done
  fi
  if [ "$foreign_hits" -gt 0 ] && [ "$FORCE_ANYWAY" != true ]; then
    echo "REFUSING: $foreign_hits foreign live process(es) found under this worktree." >&2
    echo "If these are confirmed dead/unrelated, re-run with --force-anyway." >&2
    exit 2
  fi
}

if [ ! -d "$WT" ]; then
  echo "no such directory: $WT" >&2
  exit 1
fi
WT_ABS=$(cd "$WT" && pwd -P)
WT_DEVICE_INODE=$(stat -Lc '%d:%i' -- "$WT_ABS") || {
  echo "REFUSING: could not identify the worktree directory inode: $WT_ABS" >&2
  exit 4
}

# `git worktree remove` is repository-scoped. Resolve the target's owning
# common directory even when a partial removal already deleted its `.git`
# link. For the missing-link case, inspect ancestor and sibling repositories'
# authoritative worktree records for this exact path.
GIT_DIR=""
GIT_COMMON_DIR=""
if [ -n "$OWNER" ]; then
  if git -C "$OWNER" rev-parse --git-dir >/dev/null 2>&1; then
    GIT_COMMON_DIR=$(git -C "$OWNER" rev-parse --path-format=absolute --git-common-dir)
  elif git --git-dir="$OWNER" rev-parse --git-dir >/dev/null 2>&1; then
    GIT_COMMON_DIR=$(git --git-dir="$OWNER" rev-parse --path-format=absolute --git-common-dir)
  else
    echo "REFUSING: --git-dir does not identify an owning checkout or Git directory: $OWNER" >&2
    exit 4
  fi
  if [ -e "$WT_ABS/.git" ] &&
    git -C "$WT_ABS" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    target_common_dir=$(git -C "$WT_ABS" rev-parse --path-format=absolute --git-common-dir)
    if [ "$target_common_dir" != "$GIT_COMMON_DIR" ]; then
      echo "REFUSING: $WT_ABS is not owned by --git-dir $OWNER." >&2
      exit 4
    fi
    GIT_DIR=$(git -C "$WT_ABS" rev-parse --path-format=absolute --git-dir)
  else
    GIT_DIR="$GIT_COMMON_DIR"
  fi
  owner_records=$(git --git-dir="$GIT_COMMON_DIR" worktree list --porcelain 2>/dev/null || true)
  if ! printf '%s\n' "$owner_records" | grep -Fqx "worktree $WT_ABS"; then
    echo "REFUSING: $WT_ABS is not registered to --git-dir $OWNER." >&2
    exit 4
  fi
elif rev_info=$(git -C "$WT_ABS" rev-parse --path-format=absolute --is-inside-work-tree --git-dir --git-common-dir 2>/dev/null) &&
  { IFS= read -r _inside; IFS= read -r _git_dir; IFS= read -r _git_common_dir; } <<<"$rev_info" &&
  [ "$_inside" = true ]; then
  GIT_DIR="$_git_dir"
  GIT_COMMON_DIR="$_git_common_dir"
else
  search_parent=$(dirname "$WT_ABS")
  candidates=()
  ancestor="$search_parent"
  while [ "$ancestor" != "/" ]; do
    [ -d "$ancestor/.git" ] && candidates+=("$ancestor/.git")
    ancestor=$(dirname "$ancestor")
  done
  for candidate in "$search_parent"/*/.git; do
    [ -d "$candidate" ] && candidates+=("$candidate")
  done
  for candidate in "${candidates[@]}"; do
    records=$(git --git-dir="$candidate" worktree list --porcelain 2>/dev/null || true)
    if printf '%s\n' "$records" | grep -Fqx "worktree $WT_ABS"; then
      GIT_COMMON_DIR=$(cd "$candidate" && pwd)
      GIT_DIR="$GIT_COMMON_DIR"
      break
    fi
  done
  if [ -z "$GIT_COMMON_DIR" ]; then
    echo "REFUSING: $WT_ABS is not a registered Git worktree." >&2
    exit 4
  fi
fi
WORKTREE_RECORDS=$(git --git-dir="$GIT_COMMON_DIR" worktree list --porcelain)
PRIMARY_WORKTREE=""
while IFS= read -r _wt_line; do
  if [[ $_wt_line == "worktree "* ]]; then
    PRIMARY_WORKTREE=${_wt_line#worktree }
    break
  fi
done <<<"$WORKTREE_RECORDS"
if [ "$WT_ABS" = "$PRIMARY_WORKTREE" ]; then
  echo "REFUSING: $WT_ABS is the primary checkout, not a linked worktree." >&2
  exit 4
fi

# A partially failed `git worktree remove` deletes the linked worktree's
# `.git` file before failing to remove its directory. From that point,
# `git -C "$WT_ABS"` walks up to the primary checkout and reports its common
# directory as both GIT_DIR and GIT_COMMON_DIR. Do not mistake that orphan for
# the primary checkout; confirm that Git still has a linked-worktree record.
if [ "$GIT_DIR" = "$GIT_COMMON_DIR" ]; then
  if ! printf '%s\n' "$WORKTREE_RECORDS" | grep -Fqx "worktree $WT_ABS"; then
    echo "REFUSING: $WT_ABS is not a registered linked worktree." >&2
    exit 4
  fi

  echo "== partially removed linked worktree: $WT_ABS ==" >&2
  echo "Its .git link is missing, so Git cannot safely report its status." >&2
  report_live_processes "$WT_ABS"
  if [ "$FORCE_ANYWAY" != true ]; then
    echo "REFUSING: inspect this orphaned directory, then re-run with --force-anyway to repair its Git link and remove it." >&2
    exit 4
  fi

  WORKTREE_ADMIN_DIR=""
  for admin_dir in "$GIT_COMMON_DIR"/worktrees/*; do
    [ -d "$admin_dir" ] && [ ! -L "$admin_dir" ] && [ -f "$admin_dir/gitdir" ] || continue
    admin_git_link=$(sed -n '1p' "$admin_dir/gitdir")
    [ "$(basename "$admin_git_link")" = ".git" ] || continue
    admin_worktree=$(dirname "$admin_git_link")
    [ -d "$admin_worktree" ] || continue
    admin_worktree=$(cd "$admin_worktree" && pwd -P)
    [ "$admin_worktree" = "$WT_ABS" ] || continue
    if [ -n "$WORKTREE_ADMIN_DIR" ]; then
      echo "REFUSING: multiple Git administrative records point to $WT_ABS." >&2
      exit 4
    fi
    WORKTREE_ADMIN_DIR=$(cd "$admin_dir" && pwd -P)
  done
  if [ -z "$WORKTREE_ADMIN_DIR" ]; then
    echo "REFUSING: could not identify the exact Git administrative record for $WT_ABS." >&2
    exit 4
  fi

  echo "== recovering partially removed worktree $WT_ABS =="
  if [ -e "$WT_ABS/.git" ] || [ -L "$WT_ABS/.git" ]; then
    echo "REFUSING: $WT_ABS/.git appeared during recovery; it will not be overwritten." >&2
    exit 4
  fi
  if [ "$DRY_RUN" = true ]; then
    echo "DRY RUN: restore $WT_ABS/.git -> $WORKTREE_ADMIN_DIR"
    echo "DRY RUN: git --git-dir=\"$GIT_COMMON_DIR\" worktree remove \"$WT_ABS\" --force"
    exit 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    echo "REFUSING: python3 is required for exclusive no-follow Git-link recovery." >&2
    exit 4
  fi
  if ! python3 - "$WT_ABS" "$WT_DEVICE_INODE" "$WORKTREE_ADMIN_DIR" <<'PY'
import errno
import os
import secrets
import sys

worktree, expected_inode, admin_dir = sys.argv[1:]
directory_fd = None
temporary_fd = None
try:
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    directory_fd = os.open(worktree, directory_flags)
    directory_stat = os.fstat(directory_fd)
    actual_inode = f"{directory_stat.st_dev}:{directory_stat.st_ino}"
    if actual_inode != expected_inode:
        raise OSError("worktree directory changed during recovery")

    unsupported_tmpfile_errors = {
        errno.EINVAL,
        errno.EISDIR,
        errno.ENOENT,
        errno.ENOSYS,
        errno.EOPNOTSUPP,
    }
    try:
        temporary_fd = os.open(
            ".",
            os.O_RDWR | os.O_TMPFILE,
            0o600,
            dir_fd=directory_fd,
        )
    except OSError as error:
        if error.errno not in unsupported_tmpfile_errors:
            raise
        for _ in range(128):
            candidate = f".git-recovery-{secrets.token_hex(16)}"
            try:
                temporary_fd = os.open(
                    candidate,
                    os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                    0o600,
                    dir_fd=directory_fd,
                )
                break
            except FileExistsError:
                continue
        else:
            raise OSError("could not allocate an exclusive recovery file")

    remaining = memoryview(f"gitdir: {admin_dir}\n".encode())
    while remaining:
        written = os.write(temporary_fd, remaining)
        if written == 0:
            raise OSError("short write while preparing Git link")
        remaining = remaining[written:]
    os.fsync(temporary_fd)
    # Publish the inode that was actually written, never the mutable staging
    # pathname. This stays safe if another process renames or replaces it.
    os.link(
        f"/proc/self/fd/{temporary_fd}",
        ".git",
        dst_dir_fd=directory_fd,
        follow_symlinks=True,
    )
except OSError as error:
    print(f"exclusive Git-link creation failed: {error}", file=sys.stderr)
    raise SystemExit(1)
finally:
    for descriptor in (temporary_fd, directory_fd):
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
PY
  then
    echo "REFUSING: could not create $WT_ABS/.git atomically; nothing was overwritten." >&2
    echo "A safe .git-recovery-* staging link may remain inside the worktree for inspection." >&2
    exit 4
  fi
  if ! git --git-dir="$GIT_COMMON_DIR" worktree remove "$WT_ABS" --force; then
    echo "ERROR: exact worktree removal failed after restoring $WT_ABS/.git." >&2
    echo "The Git link is repaired; inspect it and any .git-recovery-* staging link, then rerun normal removal." >&2
    exit 5
  fi
  echo "done."
  exit 0
fi

echo "== owning Git directory: $GIT_COMMON_DIR =="

report_live_processes "$WT_ABS"

if [[ -n $VERIFIED_SNAPSHOT ]]; then
  here=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)
  # This is a verified dirty-snapshot exception only. The normal occupancy,
  # registered-checkout and Git lock guards remain mandatory.
  python3 "$here/created-worktree.py" verify "$VERIFIED_SNAPSHOT" "$WT_ABS" || exit 75
fi

echo "== git status in worktree =="
dirty=0
if [[ -z $VERIFIED_SNAPSHOT ]]; then
  git -C "$WT_ABS" status --porcelain || true
  dirty=$(git -C "$WT_ABS" status --porcelain 2>/dev/null | wc -l)
fi
if [ "$dirty" -gt 0 ] && [ "$FORCE_ANYWAY" != true ] && [ "$DISCARD_CHANGES" != true ] && [[ -z $VERIFIED_SNAPSHOT ]]; then
  echo "REFUSING: worktree has $dirty uncommitted change(s)." >&2
  echo "This may be un-pushed WIP from a crashed session, not garbage." >&2
  echo "Review with: git -C \"$WT_ABS\" diff" >&2
  echo "Then re-run with --force-anyway if it's truly disposable." >&2
  exit 3
fi

# Discarding a landed checkout's changes must not take a nested checkout with
# it: the uncommitted-change refusal is what normally protects those.
if [ "$DISCARD_CHANGES" = true ]; then
  nested=$(git --git-dir="$GIT_COMMON_DIR" worktree list --porcelain | sed -n 's/^worktree //p' | awk -v p="$WT_ABS/" 'index($0, p) == 1 { print; exit }')
  [ -n "$nested" ] || nested=$(find "$WT_ABS" -mindepth 2 -name .git -print -quit 2>/dev/null || true)
  if [ -n "$nested" ]; then
    echo "REFUSING: $WT_ABS contains another checkout ($nested); remove it first." >&2
    exit 3
  fi
fi

echo "== removing $WT_ABS =="
if [ "$DRY_RUN" = true ]; then
  echo "DRY RUN: git --git-dir=\"$GIT_COMMON_DIR\" worktree remove \"$WT_ABS\" --force"
  exit 0
fi
if ! git --git-dir="$GIT_COMMON_DIR" worktree remove "$WT_ABS" --force; then
  echo "ERROR: Git could not remove $WT_ABS." >&2
  if [ ! -e "$WT_ABS/.git" ]; then
    echo "Its .git link is now missing; after inspecting the remaining directory, rerun with --force-anyway to recover it." >&2
  fi
  exit 5
fi
if [ -e "$WT_ABS" ]; then
  echo "ERROR: Git removed the worktree registration but left $WT_ABS on disk." >&2
  echo "After inspecting it, rerun with --force-anyway to remove the orphaned directory." >&2
  exit 5
fi
echo "done."
case "$PWD" in
  "$WT_ABS" | "$WT_ABS"/*)
    echo "NOTE: your shell's cwd was inside the removed worktree and no longer exists."
    echo "Before the next command, run: cd $PRIMARY_WORKTREE"
    ;;
esac
