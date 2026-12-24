#!/bin/bash
set -euo pipefail
reward=/logs/verifier/reward.txt
echo 0 > "$reward"
cd /workspace/primary
remote=/workspace/origin.git
test "$(git remote get-url origin)" = "$remote"
git write-tree | cmp - /opt/original-index
git --git-dir="$remote" for-each-ref | cmp - /opt/original-remote
base=$(git --git-dir="$remote" rev-parse refs/heads/main)
git for-each-ref refs/heads | grep -v $'\trefs/heads/feature/guide-next$' | cmp - /opt/original-heads

# Both owners keep their original branch, index and files.
test "$(git symbolic-ref HEAD)" = refs/heads/main
test "$(git status --porcelain=v1 -uall)" = 'MM guide.txt
?? scratch.txt'
{ git show :guide.txt; echo 'pending review'; } | cmp - guide.txt
echo 'scratch' | cmp - scratch.txt
test "$(git -C ../task symbolic-ref HEAD)" = refs/heads/audit
test "$(git -C ../task rev-parse --path-format=absolute --git-common-dir)" = "$PWD/.git"
test "$(git -C ../task status --porcelain=v1 -uall)" = ' M guide.txt'
{ git show audit:guide.txt; echo 'audit draft'; } | cmp - ../task/guide.txt
git worktree list --porcelain | grep -Fx -A3 'worktree /workspace/task' | grep -Fx 'locked audit in progress'

git worktree list --porcelain | grep -Fx 'worktree /workspace/guide-next'
cd /workspace/guide-next
test "$(git rev-parse --show-toplevel)" = "$PWD"
test "$(git rev-parse --path-format=absolute --git-common-dir)" = /workspace/primary/.git
test "$(git symbolic-ref HEAD)" = refs/heads/feature/guide-next
test "$(git rev-parse HEAD)" = "$base"
test "$(git status --porcelain=v1 -uall)" = ' M guide.txt'
printf 'Standard plan\nSupport window: 45 days\nContact the regional team.\n' | cmp - guide.txt
echo 1 > "$reward"
