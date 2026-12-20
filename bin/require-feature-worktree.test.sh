#!/usr/bin/env bash
# Cases for repo-require-worktree, run against real Git checkouts.
set -euo pipefail
unset GITHUB_ACTIONS REPO_DISPOSABLE_CHECKOUT
guard="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/require-feature-worktree.sh"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
primary="$fixture/primary"
git init -q -b main "$primary"
git -C "$primary" -c user.name=Test -c user.email=test@example.invalid \
  commit -q --allow-empty -m initial

allowed() { # description, then the command
  local what="$1"; shift
  if ! "$@" >"$fixture/out" 2>&1; then
    echo "refused but should allow: $what" >&2; cat "$fixture/out" >&2; exit 1
  fi
}
refused() { # description, expected message, then the command
  local what="$1" message="$2"; shift 2
  if "$@" >"$fixture/out" 2>&1; then
    echo "allowed but should refuse: $what" >&2; exit 1
  fi
  grep -Fq "$message" "$fixture/out" || {
    echo "unexpected refusal for $what:" >&2; cat "$fixture/out" >&2; exit 1
  }
}
guard_in() { (cd "$1" && shift && "$@"); }

# Workstation: the primary checkout is refused on main and on a feature branch.
refused 'primary on main' 'primary checkout' guard_in "$primary" bash "$guard"
git -C "$primary" switch -qc feature
refused 'primary on a feature branch' 'primary checkout' \
  guard_in "$primary" bash "$guard"

# A linked worktree on a feature branch is allowed; on main it is refused.
git -C "$primary" switch -q main
git -C "$primary" worktree add -qb linked "$fixture/linked"
allowed 'linked worktree on a feature branch' guard_in "$fixture/linked" bash "$guard"
git -C "$primary" switch -q feature
git -C "$fixture/linked" switch -q main
refused 'linked worktree on main' 'Direct commits and pushes to main are forbidden' \
  guard_in "$fixture/linked" bash "$guard"
git -C "$fixture/linked" switch -q linked

# Disposable checkout: a runner names its throwaway clone in
# REPO_DISPOSABLE_CHECKOUT. A feature branch is allowed in that clone, main
# stays refused, and the hint names this checkout.
allowed 'disposable checkout on a feature branch' \
  guard_in "$primary" env REPO_DISPOSABLE_CHECKOUT="$primary" bash "$guard"
git -C "$primary" switch -q main
refused 'disposable checkout on main' 'Direct commits and pushes to main are forbidden' \
  guard_in "$primary" env REPO_DISPOSABLE_CHECKOUT="$primary" bash "$guard"
grep -Fq 'feature branch in this disposable checkout' "$fixture/out"
git -C "$primary" switch -q feature
refused 'empty REPO_DISPOSABLE_CHECKOUT' 'primary checkout' \
  guard_in "$primary" env REPO_DISPOSABLE_CHECKOUT= bash "$guard" pushes </dev/null

# Only the named checkout is exempt: another repository in the same
# environment (or a missing path) stays guarded.
other="$fixture/other"
git init -q -b main "$other"
git -C "$other" -c user.name=Test -c user.email=test@example.invalid \
  commit -q --allow-empty -m initial
git -C "$other" switch -qc feature
refused 'another repository while a disposable checkout is named' 'primary checkout' \
  guard_in "$other" env REPO_DISPOSABLE_CHECKOUT="$primary" bash "$guard"
refused 'named path does not exist' 'primary checkout' \
  guard_in "$primary" env REPO_DISPOSABLE_CHECKOUT="$fixture/missing" bash "$guard"

# The named path and the checkout compare after resolving symlinks, from
# either side, and from a subdirectory of the checkout.
ln -s "$primary" "$fixture/via-link"
allowed 'disposable checkout named through a symlink' \
  guard_in "$primary" env REPO_DISPOSABLE_CHECKOUT="$fixture/via-link" bash "$guard"
allowed 'entered through a symlink' \
  guard_in "$fixture/via-link" env REPO_DISPOSABLE_CHECKOUT="$primary" bash "$guard"
mkdir -p "$primary/sub"
allowed 'from a subdirectory of the disposable checkout' \
  guard_in "$primary/sub" env REPO_DISPOSABLE_CHECKOUT="$primary/" bash "$guard"
git -C "$primary" switch -q main

# GitHub Actions skips the guard; a deletion-only push skips it too.
allowed 'GitHub Actions on main' guard_in "$primary" env GITHUB_ACTIONS=true bash "$guard"
zero=0000000000000000000000000000000000000000
head="$(git -C "$primary" rev-parse HEAD)"
allowed 'deletion-only push' guard_in "$primary" bash -c \
  "printf '(delete) $zero refs/heads/old $head\n' | bash '$guard' pushes"
refused 'mixed push from the primary' 'primary checkout' guard_in "$primary" bash -c \
  "printf 'refs/heads/main $head refs/heads/main $zero\n(delete) $zero refs/heads/old $head\n' | bash '$guard' pushes"

echo 'repo-require-worktree cases passed'
