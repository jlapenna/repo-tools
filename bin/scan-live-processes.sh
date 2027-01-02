#!/usr/bin/env bash
# Scan /proc for processes whose cwd is under (or equals) a given path.
set -euo pipefail

target="${1:?usage: repo-scan-live-processes <directory> [--foreign-only]}"
shift
foreign_only=false
if (($#)); then
  [[ $# == 1 && $1 == --foreign-only ]] || {
    echo 'usage: repo-scan-live-processes <directory> [--foreign-only]' >&2
    exit 64
  }
  foreign_only=true
fi
target=$(cd "$target" && pwd -P)
readonly PROC_ROOT=/proc

declare -A ppid_of=() sid_of=() start_of=()
own_root=""
my_sid=""

read_process_identity() {
  local pid=$1 process_stat rest
  identity_ppid=""; identity_sid=""; identity_start=""
  IFS= read -r process_stat 2>/dev/null < "$PROC_ROOT/$pid/stat" || return 1
  [[ ${process_stat%% *} == "$pid" ]] || return 1
  rest=${process_stat##*) }
  # shellcheck disable=SC2086
  set -- $rest # state ppid pgrp session ... starttime (field 22)
  [[ ${2:-} =~ ^(0|[1-9][0-9]{0,9})$ && ${4:-} =~ ^(0|[1-9][0-9]{0,9})$ &&
     ${20:-} =~ ^(0|[1-9][0-9]{0,19})$ ]] || return 1
  identity_ppid=$2; identity_sid=$4; identity_start=${20}
}

identity_matches_snapshot() {
  local pid=$1
  read_process_identity "$pid" || return 1
  [[ -n ${start_of[$pid]:-} && ${ppid_of[$pid]:-} == "$identity_ppid" &&
     ${sid_of[$pid]:-} == "$identity_sid" && ${start_of[$pid]} == "$identity_start" ]]
}

require_self_identity() {
  if [[ -z ${sid_of[$$]:-} ]] || ! identity_matches_snapshot "$$"; then
    echo 'foreign process classification unavailable: caller identity is unverified' >&2
    return 75
  fi
}

if [[ $foreign_only == true ]]; then
  while IFS=' ' read -r pid ppid sid start; do
    ppid_of[$pid]=$ppid
    sid_of[$pid]=$sid
    start_of[$pid]=$start
  done < <(awk '
    BEGIN {
      for (k = 1; k < ARGC; k++) {
        f = ARGV[k]
        if ((getline line < f) <= 0) { close(f); continue }
        close(f)
        p = f
        sub(/\/stat$/, "", p)
        sub(/^.*\//, "", p)
        i = index(line, " ")
        if (i == 0 || substr(line, 1, i - 1) != p) continue
        r = line
        sub(/^.*\) /, "", r)
        if (r == line) continue
        n = split(r, a, " ")
        if (n >= 20 &&
            a[2] ~ /^(0|[1-9][0-9]*)$/ && length(a[2]) <= 10 &&
            a[4] ~ /^(0|[1-9][0-9]*)$/ && length(a[4]) <= 10 &&
            a[20] ~ /^(0|[1-9][0-9]*)$/ && length(a[20]) <= 20) {
          print p, a[2], a[4], a[20]
        }
      }
      exit
    }
  ' "$PROC_ROOT"/[0-9]*/stat 2>/dev/null)
  my_sid=${sid_of[$$]:-}
  require_self_identity
  ancestors=()
  current=$$
  remaining=${#ppid_of[@]}
  while [[ -n $my_sid && $current =~ ^(0|[1-9][0-9]{0,9})$ && $current -gt 1 && $remaining -gt 0 ]]; do
    remaining=$((remaining - 1))
    identity_matches_snapshot "$current" || break
    [[ ${sid_of[$current]:-} == "$my_sid" ]] || break
    ancestors+=("$current")
    parent=${ppid_of[$current]:-}
    [[ -n $parent && $parent != "$current" ]] || break
    current=$parent
  done
fi

is_own_process() {
  local current=$1 parent remaining=${#ppid_of[@]}
  [[ -n $own_root && -n $my_sid ]] || return 1
  while [[ $current =~ ^(0|[1-9][0-9]{0,9})$ && $current -gt 1 && $remaining -gt 0 ]]; do
    remaining=$((remaining - 1))
    # A detached session or missing metadata remains foreign, even when it
    # descends from an ancestor of this caller. Never infer ownership by cwd.
    identity_matches_snapshot "$current" || return 1
    [[ ${sid_of[$current]:-} == "$my_sid" ]] || return 1
    [[ $current != "$own_root" ]] || return 0
    parent=${ppid_of[$current]:-}
    [[ -n $parent && $parent != "$current" ]] || return 1
    current=$parent
  done
  return 1
}

found=0
scan_complete=false
hit_pids=()
hit_links=()
hit_dirs=()
declare -A hit_set=()
# One find reads every cwd link: a readlink per process took most of the run
# time on a busy host. A process that exits meanwhile, or whose link is
# unreadable, yields no usable link.
# List the processes first, so that the scan's own helper is not among them.
cwd_links=("$PROC_ROOT"/[0-9]*/cwd)
# "/" comes last and marks a scan that was not cut short.
while IFS= read -r -d '' pid_dir && IFS= read -r -d '' link; do
  if [[ $pid_dir == / ]]; then
    scan_complete=true
    continue
  fi
  pid_dir=${pid_dir%/cwd}
  pid=${pid_dir##*/}
  case "$link" in
    "$target" | "$target"/*) ;;
    *) continue ;;
  esac
  hit_pids+=("$pid")
  hit_links+=("$link")
  hit_dirs+=("$pid_dir")
  hit_set[$pid]=1
done < <(find "${cwd_links[@]}" / -maxdepth 0 -printf '%p\0%l\0' 2>/dev/null)
if [[ $scan_complete != true ]]; then
  echo 'live process scan unavailable: could not read process directories' >&2
  exit 75
fi

if [[ $foreign_only == true ]]; then
  require_self_identity
  for ancestor in "${ancestors[@]}"; do
    if [[ -n ${hit_set[$ancestor]:-} ]]; then
      own_root=$ancestor
    fi
  done
fi

for i in "${!hit_pids[@]}"; do
  pid=${hit_pids[$i]}
  link=${hit_links[$i]}
  pid_dir=${hit_dirs[$i]}
  if [[ $foreign_only == true ]] && is_own_process "$pid"; then
    continue
  fi
  if [[ $foreign_only == true ]]; then
    IFS= read -r cmd 2>/dev/null <"$pid_dir/comm" || cmd="?"
  else
    cmd=$(tr '\0' ' ' <"$pid_dir/cmdline" 2>/dev/null || echo "?")
  fi
  echo "$pid  $link  $cmd"
  found=1
done

if [ "$found" -eq 0 ]; then
  echo "no live processes found under: $target" >&2
fi
