#!/usr/bin/env bash
# Sweep the linked worktrees of a repository: remove the ones whose work has
# landed and that nothing is using; report everything else.
#
# Usage: repo-sweep-worktrees [--repo <checkout>] [--base <ref>] [--path <worktree>] [--under <directory>] [--remove-hook <executable>] [--delete]
#
# A worktree is SAFE to remove only when all of these hold:
#   - its tree is clean (no uncommitted or untracked-but-tracked-path changes);
#   - no process has its cwd inside it (run this from the primary checkout);
#   - its branch has no OPEN pull request; and
#   - its work is in the base: the tip is an ancestor of --base, or the
#     exact branch head was merged by a PR whose merge commit is on the base.
# Missing PR ownership data is unverified, never permission to delete.
# A rejected or missing gh credential exits 77 after the report.
# Anything else is KEEP with the reason. Nothing is removed without --delete.
# In unscoped sweeps, unlocked missing-directory worktree registrations are
# reported as SAFE (prunable:directory-missing) and pruned on --delete while
# keeping their branches.
# Nested worktrees are removed before their parents. Removal goes through
# safe-remove-worktree, which re-checks live processes and cleanliness.
# Archiving modes (--park-*, --retire-created-hours) never archive landed work:
# a verified-landed checkout is removed outright and its leftover uncommitted
# files are discarded. Without PR data they fall back to archiving.
#
# Output: one tab-separated line per worktree: VERDICT  path  branch  reason,
# where VERDICT is SAFE, REMOVED, FAILED, or KEEP. Lines starting with '#' are
# commentary.
set -euo pipefail

REPO=""
BASE=""
DELETE=false
ONLY_PATH=""
REMOVE_HOOK=""
PARK_UNMERGED=false
PARK_INACTIVE=false
IDLE_HOURS=0
CREATED_HOURS=0
UNDER=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --repo) [ "$#" -ge 2 ] || { echo "--repo requires a path" >&2; exit 64; }; REPO="$2"; shift ;;
    --base) [ "$#" -ge 2 ] || { echo "--base requires a ref" >&2; exit 64; }; BASE="$2"; shift ;;
    --path) [ "$#" -ge 2 ] || exit 64; ONLY_PATH=$(realpath -e -- "$2"); shift ;;
    --under) [ "$#" -ge 2 ] || exit 64; UNDER+=("$(realpath -m -- "$2")"); shift ;;
    --remove-hook) [ "$#" -ge 2 ] || exit 64; REMOVE_HOOK=$(realpath -e -- "$2"); shift ;;
    --delete) DELETE=true ;;
    --park-unmerged) PARK_UNMERGED=true ;;
    --park-inactive) PARK_INACTIVE=true ;;
    --idle-hours) [[ $# -ge 2 && $2 =~ ^[0-9]+$ ]] || exit 64; IDLE_HOURS=$2; shift ;;
    --retire-created-hours) [[ $# -ge 2 && $2 =~ ^[1-9][0-9]*$ ]] || exit 64; CREATED_HOURS=$2; shift ;;
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 64 ;;
  esac
  shift
done
[[ $PARK_INACTIVE == false || ( $IDLE_HOURS -gt 0 ) ]] || {
  echo '--park-inactive requires a positive --idle-hours window' >&2; exit 64;
}
[[ $CREATED_HOURS == 0 || ( $PARK_INACTIVE == false && $PARK_UNMERGED == false && $IDLE_HOURS == 0 ) ]] || {
  echo '--retire-created-hours cannot be combined with inactivity parking' >&2; exit 64;
}
export GIT_OPTIONAL_LOCKS=0

here=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)
# shellcheck source=bin/cleanup-evidence.sh
source "$here/cleanup-evidence.sh"
source "$here/worktree-idle.sh"
REMOVER="$here/safe-remove-worktree.sh"
SCANNER="$here/scan-live-processes.sh"
[ -x "$REMOVER" ] && [ -x "$SCANNER" ] || { echo "missing sibling scripts next to $0" >&2; exit 70; }
[[ -z $REMOVE_HOOK || -x $REMOVE_HOOK ]] || { echo "remove hook is not executable: $REMOVE_HOOK" >&2; exit 64; }

[ -n "$REPO" ] || REPO=$PWD
COMMON=$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) ||
  { echo "not a git repository: $REPO" >&2; exit 1; }
RECORDS=$(git --git-dir="$COMMON" worktree list --porcelain)
PRIMARY=""
while IFS= read -r _wt_line; do
  if [[ $_wt_line == "worktree "* ]]; then
    PRIMARY=${_wt_line#worktree }
    break
  fi
done <<<"$RECORDS"
# Landing is judged against the integration branch, never the primary's HEAD:
# a primary parked on an unmerged commit must not make that commit "landed".
# Retirement without an integration branch archives instead.
if [ -z "$BASE" ]; then
  if resolved=$(git -C "$PRIMARY" rev-parse -q --verify 'origin/main^{commit}' 2>/dev/null); then
    BASE=$resolved
  elif git -C "$PRIMARY" rev-parse -q --verify origin/main >/dev/null 2>&1; then
    echo "unknown base ref: origin/main" >&2; exit 1
  elif resolved=$(git -C "$PRIMARY" rev-parse -q --verify 'main^{commit}' 2>/dev/null); then
    BASE=$resolved
  elif [[ $PARK_INACTIVE != true && $CREATED_HOURS == 0 ]] ||
    git -C "$PRIMARY" rev-parse -q --verify main >/dev/null 2>&1; then
    echo "unknown base ref: main" >&2; exit 1
  fi
else
  BASE=$(git -C "$PRIMARY" rev-parse -q --verify "$BASE^{commit}" 2>/dev/null) || { echo "unknown base ref: $BASE" >&2; exit 1; }
fi
# Landed work is finished, so the archiving modes remove it instead.
archiving() { [[ $CREATED_HOURS != 0 || $PARK_INACTIVE == true || $PARK_UNMERGED == true ]]; }
# Retirement modes keep working without GitHub; they only lose the landed check.
needs_prs() { [[ $PARK_INACTIVE != true && $CREATED_HOURS == 0 ]]; }
landed_evidence() {
  [[ -n $BASE ]] || { echo unverified:no-integration-base; return 1; }
  cleanup_evidence "$PRIMARY" "$BASE" "$1" "$2"
}

if ! cleanup_load_prs "$PRIMARY"; then
  if ! needs_prs; then
    echo '# PR data unavailable; landed checkouts are archived like unmerged ones' >&2
  elif [[ -n $CLEANUP_PRS_AUTH_FAILED ]]; then
    echo '# ERROR: GitHub rejected the gh credential; PR verdicts are impossible until it is repaired' >&2
  else
    echo '# PR data unavailable; keeping unverified worktrees' >&2
  fi
fi

has_active_git_operation() {
  local admin name
  admin=$(git -C "$1" rev-parse --absolute-git-dir 2>/dev/null) || return 0
  for name in MERGE_HEAD MERGE_AUTOSTASH CHERRY_PICK_HEAD REVERT_HEAD \
    rebase-apply rebase-merge sequencer BISECT_LOG index.lock HEAD.lock; do
    if [ -e "$admin/$name" ] || [ -L "$admin/$name" ]; then
      return 0
    fi
  done
  return 1
}

WORKTREE_EVIDENCE_REASON=""
WORKTREE_CREATED_ELIGIBLE=false

worktree_evidence() {
  local reason skip_occ=${4:-false}
  local -a extra=()
  WORKTREE_EVIDENCE_REASON=""
  WORKTREE_CREATED_ELIGIBLE=false
  if [[ $CREATED_HOURS != 0 ]]; then
    [[ $skip_occ != true ]] || extra=(--skip-occupancy)
    local landed=""
    landed=$(landed_evidence "$1" "$2" 2>/dev/null) || landed=""
    if reason=$(python3 "$here/created-worktree.py" eligible "$3" "$CREATED_HOURS" "${extra[@]}" 2>&1); then
      WORKTREE_CREATED_ELIGIBLE=true
      if [[ -n $landed ]]; then WORKTREE_EVIDENCE_REASON=$landed; else WORKTREE_EVIDENCE_REASON=$reason; fi
      return 0
    fi
    # A clean, verified-landed checkout with no active Git operation has no
    # uncommitted edits or autostash state to lose, so creation-age or orphaned
    # REBASE_HEAD refusals need not hold it back.
    if [[ -n $landed ]] &&
      [ "$(dirty_count "$3")" -eq 0 ] &&
      ! has_active_git_operation "$3"; then
      WORKTREE_EVIDENCE_REASON=$landed; return 0
    fi
    WORKTREE_EVIDENCE_REASON=$reason; return 1
  fi
  # Explicit cold-checkout retirement does not discard Git history or claim a
  # merge. Local inactivity/occupancy and preservation are its authority; PRs
  # and branches remain available. Landed work is removed, never archived.
  if [[ $PARK_INACTIVE == true ]]; then
    if landed=$(landed_evidence "$1" "$2" 2>/dev/null); then WORKTREE_EVIDENCE_REASON=$landed; else WORKTREE_EVIDENCE_REASON=parkable:inactive; fi
    return 0
  fi
  if reason=$(cleanup_evidence "$PRIMARY" "$BASE" "$1" "$2"); then
    WORKTREE_EVIDENCE_REASON=$reason; return 0
  fi
  if [[ $PARK_UNMERGED == true && $reason == unverified:unmerged ]]; then
    # Published work may use a different local name. Keep an upstream alias
    # or a commit included in an open PR, even though parking preserves it.
    local upstream known_tips known_json
    upstream=$(git -C "$PRIMARY" config "branch.$1.merge" 2>/dev/null || true)
    upstream=${upstream#refs/heads/}
    if [[ -n $upstream ]] && jq -e --arg branch "$upstream" \
      'any(.[]; .state=="OPEN" and .headRefName==$branch and
        .headRepository!=null and .headRepository==.baseRepository)' <<<"$CLEANUP_PRS" >/dev/null; then
      WORKTREE_EVIDENCE_REASON='open-pr'; return 1
    fi
    # Query known refs once instead of spawning Git for every open PR.
    # Large upstreams can have thousands of unrelated/unknown fork heads.
    known_tips=$(git -C "$PRIMARY" for-each-ref --contains "$2" \
      --format='%(objectname)' refs/heads/ refs/remotes/) || {
      WORKTREE_EVIDENCE_REASON=unverified:ref-ownership-check-failed; return 1;
    }
    known_json=$(printf '%s\n' "$known_tips" | jq -Rsc 'split("\n")|map(select(.!=""))')
    if printf '%s\n%s\n' "$CLEANUP_PRS" "$known_json" | jq -es \
      '.[0] as $prs | (.[1]|map({key:.,value:true})|from_entries) as $known |
       any($prs[]; .state=="OPEN" and $known[.headRefOid // ""]==true)' >/dev/null; then
      WORKTREE_EVIDENCE_REASON='open-pr'; return 1
    fi
    WORKTREE_EVIDENCE_REASON=parkable:unmerged; return 0
  fi
  WORKTREE_EVIDENCE_REASON=$reason; return 1
}

live_count() {
  local occupants line n=0
  occupants=$("$SCANNER" "$1" --foreign-only 2>/dev/null) || return 1
  while IFS= read -r line; do
    [[ $line =~ ^[0-9]+\  ]] && n=$((n + 1))
  done <<<"$occupants"
  echo "$n"
}

# Uncommitted changes in a worktree, not counting files that belong to a
# worktree nested inside it (a child under .claude/worktrees/ shows up as
# untracked in its parent, and is removed first anyway).
dirty_count() {
  local wt="$1" line rel abs nw skip n=0
  local -a nested=()
  while IFS= read -r nw; do [ -n "$nw" ] && nested+=("$nw"); done < <(printf '%s\n' "$RECORDS" | sed -n "s#^worktree \($wt/.*\)#\1#p")
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    rel=${line:3}; rel=${rel%\"}; rel=${rel#\"}
    abs="$wt/${rel%/}" # git lists a nested repository as "?? dir/"
    skip=false
    if [ "${line:0:2}" = "??" ]; then
      for nw in "${nested[@]}"; do
        case "$abs" in "$nw" | "$nw"/*) skip=true; break ;; esac
        case "$nw" in "$abs"/*) skip=true; break ;; esac # an ancestor dir of the nested worktree
      done
    fi
    [ "$skip" = true ] || n=$((n + 1))
  done < <(git -C "$wt" status --porcelain --untracked-files=all 2>/dev/null)
  echo "$n"
}

emit() { printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4"; }

in_scope() {
  local candidate=$1 root
  [[ -z $ONLY_PATH || $candidate == "$ONLY_PATH" ]] || return 1
  ((${#UNDER[@]} > 0)) || return 0
  for root in "${UNDER[@]}"; do
    [[ $candidate == "$root"/* ]] && return 0
  done
  return 1
}

safe_paths=()
safe_branches=()
safe_heads=()
safe_reasons=()
prunable_paths=()
prunable_branches=()
path=""; head=""; branch=""; locked=false
while IFS= read -r line; do
  case "$line" in
    "worktree "*) path=${line#worktree }; head=""; branch=""; locked=false ;;
    "HEAD "*) head=${line#HEAD } ;;
    "branch "*) branch=${line#branch refs/heads/} ;;
    locked*) locked=true ;;
    "")
      [ -n "$path" ] || continue
      if [ "$path" != "$PRIMARY" ] && in_scope "$path"; then
        if [ ! -d "$path" ]; then
          if [ "$locked" = true ]; then
            emit KEEP "$path" "$branch" "locked"
          elif [[ -z $ONLY_PATH && ${#UNDER[@]} -eq 0 ]]; then
            emit SAFE "$path" "$branch" "prunable:directory-missing"
            prunable_paths+=("$path"); prunable_branches+=("$branch")
          else
            emit KEEP "$path" "$branch" "directory missing (git worktree prune)"
          fi
        elif [ "$locked" = true ]; then
          emit KEEP "$path" "$branch" "locked"
        elif [[ $CREATED_HOURS == 0 ]] && dirty=$(dirty_count "$path") && [ "$dirty" -gt 0 ] &&
          ! { archiving && landed_evidence "$branch" "$head" >/dev/null 2>&1; }; then
          emit KEEP "$path" "$branch" "dirty: $dirty uncommitted change(s)"
        elif ! live=$(live_count "$path"); then
          emit KEEP "$path" "$branch" 'occupancy-unverifiable'
        elif [ "$live" -gt 0 ]; then
          emit KEEP "$path" "$branch" "live: $live process(es) with cwd inside"
        elif [[ $CREATED_HOURS == 0 ]] && ! idle_reason=$(cleanup_worktree_idle "$path" "$branch" "$IDLE_HOURS"); then
          emit KEEP "$path" "$branch" "$idle_reason"
        else
          if worktree_evidence "$branch" "$head" "$path" true; then
            reason=$WORKTREE_EVIDENCE_REASON
            emit SAFE "$path" "$branch" "$reason"
            safe_paths+=("$path"); safe_branches+=("$branch"); safe_heads+=("$head"); safe_reasons+=("$reason")
          else
            emit KEEP "$path" "$branch" "$WORKTREE_EVIDENCE_REASON"
          fi
        fi
      fi
      path=""; head=""; branch=""
      ;;
  esac
done <<<"$RECORDS
"

# A dead credential pins every worktree KEEP on every run, so fail loudly
# (EX_NOPERM) instead of reporting a clean sweep. Nothing can be SAFE here.
if [[ -n ${CLEANUP_PRS_AUTH_FAILED:-} ]] && needs_prs; then
  echo '# ERROR: gh credential rejected (bad credentials / not logged in); KEEP unverified:gh-auth-failed is not a verdict.' >&2
  echo '# Fix on this host as this user: gh auth status, then gh auth login -h github.com' >&2
  exit 77
fi

total_safe=$(( ${#safe_paths[@]} + ${#prunable_paths[@]} ))
[ "$DELETE" = true ] || { echo "# ${total_safe} removable worktree(s); re-run with --delete to remove them" >&2; exit 0; }
[ "$total_safe" -gt 0 ] || exit 0

if [ "${#prunable_paths[@]}" -gt 0 ]; then
  git --git-dir="$COMMON" worktree prune
  remaining_records=$(git --git-dir="$COMMON" worktree list --porcelain)
  for i in "${!prunable_paths[@]}"; do
    p=${prunable_paths[$i]}; b=${prunable_branches[$i]}
    if printf '%s\n' "$remaining_records" | grep -Fxq -- "worktree $p"; then
      emit FAILED "$p" "$b" "git worktree prune did not remove missing-directory registration"
    else
      emit REMOVED "$p" "$b" "pruned missing directory registration${b:+; branch $b kept}"
    fi
  done
fi
[ "${#safe_paths[@]}" -gt 0 ] || exit 0

# Deepest paths first so a nested worktree goes before the parent that contains it.
if [ "${#safe_paths[@]}" -eq 1 ]; then
  order=0
else
  order=$(for i in "${!safe_paths[@]}"; do printf '%s\t%s\n' "$(tr -cd '/' <<<"${safe_paths[$i]}" | wc -c)" "$i"; done | sort -k1,1nr | cut -f2)
fi
for i in $order; do
  p=${safe_paths[$i]}; b=${safe_branches[$i]}
  h=${safe_heads[$i]}; r=${safe_reasons[$i]}
  WORKTREE_CREATED_ELIGIBLE=false
  if [[ $CREATED_HOURS != 0 && $r == parkable:created-age ]]; then
    # Re-check HEAD and landing here; created-worktree.py retire immediately
    # re-verifies every creation-age, Git-state, and occupancy invariant.
    if [[ $(git -C "$p" rev-parse HEAD 2>/dev/null || true) != "$h" ]]; then
      emit KEEP "$p" "$b" 'unverified:plan-changed'; continue
    fi
    if ! current_reason=$(landed_evidence "$b" "$h" 2>/dev/null); then
      current_reason=$r
    elif [[ $(git -C "$p" rev-parse HEAD 2>/dev/null || true) != "$h" ]]; then
      emit KEEP "$p" "$b" 'unverified:plan-changed'; continue
    fi
  elif { needs_prs && ! cleanup_load_prs "$PRIMARY"; } ||
    ! worktree_evidence "$b" "$h" "$p" ||
    [[ $(git -C "$p" rev-parse HEAD) != "$h" ]] ||
    { [[ $CREATED_HOURS == 0 ]] && ! cleanup_worktree_idle "$p" "$b" "$IDLE_HOURS" >/dev/null; }; then
    emit KEEP "$p" "$b" 'unverified:plan-changed'; continue
  else
    current_reason=$WORKTREE_EVIDENCE_REASON
  fi
  if [[ $current_reason == parkable:* ]]; then
    park_status=0
    if [[ $CREATED_HOURS != 0 ]]; then
      out=$(python3 "$here/created-worktree.py" retire "$p" "$h" "$REMOVE_HOOK" "$CREATED_HOURS" 2>&1) || park_status=$?
    else
      out=$("$here/park-worktree.sh" "$p" "$h" "$REMOVE_HOOK" "$IDLE_HOURS" 2>&1) || park_status=$?
    fi
    if [[ $park_status == 75 && -e $p ]]; then
      if [[ $CREATED_HOURS != 0 && -n $out ]]; then printf '%s\n' "$out" >&2; fi
      emit KEEP "$p" "$b" 'parking-refused:snapshot-or-resources-changed'
    elif [[ $park_status != 0 ]]; then
      printf '%s\n' "$out" >&2
      emit FAILED "$p" "$b" 'parking failed; inspect retained archive and worktree'
    else
      archive=$(tail -n 1 <<<"$out")
      emit PARKED "$p" "$b" "branch retained; restore with repo-restore-worktree $archive"
    fi
    continue
  fi
  # The remover re-checks live processes and cleanliness right before acting.
  # Archiving modes reach here only with landed evidence, whose leftovers go.
  remover=$REMOVER
  if archiving; then
    # A parent's landing never authorizes deleting a checkout nested inside it.
    nested_inside=false
    while IFS= read -r _wt_line; do
      [[ $_wt_line == "worktree $p/"* ]] && { nested_inside=true; break; }
    done < <(git --git-dir="$COMMON" worktree list --porcelain)
    if [[ $nested_inside == true ]]; then
      emit KEEP "$p" "$b" 'nested-worktree-inside'; continue
    fi
    # Only discard leftover edits when creation-age eligibility passed after
    # landing verification (or in non-creation-age archiving modes). Clean
    # landed shortcuts use $REMOVER so any edit appearing after audit still
    # aborts removal.
    if [[ $CREATED_HOURS == 0 || $WORKTREE_CREATED_ELIGIBLE == true ]]; then
      remover="$here/remove-landed-worktree.sh"
    elif [[ $r == parkable:created-age ]]; then
      if python3 "$here/created-worktree.py" eligible "$p" "$CREATED_HOURS" >/dev/null 2>&1; then
        remover="$here/remove-landed-worktree.sh"
      elif has_active_git_operation "$p"; then
        emit KEEP "$p" "$b" 'unverified:plan-changed'; continue
      fi
    fi
  fi
  hook_status=0
  if [[ -n $REMOVE_HOOK ]]; then
    out=$("$REMOVE_HOOK" "$p" "$remover" 2>&1) || hook_status=$?
  else
    out=$("$remover" "$p" 2>&1) || true
  fi
  [[ -z $out ]] || printf '%s\n' "$out" >&2
  if [[ $hook_status != 0 ]]; then
    if [[ $hook_status == 75 && -e "$p" ]]; then
      emit KEEP "$p" "$b" 'consumer-resources-in-use'; continue
    fi
    if [[ ! -e "$p" ]]; then
      emit FAILED "$p" "$b" "remove-hook exited $hook_status after removal; branch kept"
    else
      emit FAILED "$p" "$b" "remove-hook exited $hook_status; worktree and branch kept"
    fi
    continue
  fi
  if [ -e "$p" ]; then
    reason=$(grep -m1 -E 'REFUSING|ERROR' <<<"$out" || echo "safe-remove-worktree failed")
    emit FAILED "$p" "$b" "$reason"
    continue
  fi
  note="removed"
  # Checkout retirement keeps every branch; only merged-cleanup deletes them.
  if [ -n "$b" ] && ! needs_prs; then
    note="removed; branch $b kept"
  elif [ -n "$b" ]; then
    if cleanup_delete_branch "$PRIMARY" "$b" "$h" false >/dev/null 2>&1; then note="removed; branch $b deleted"; else note="removed; branch $b kept (occupied or changed)"; fi
  fi
  emit REMOVED "$p" "$b" "$note"
done
