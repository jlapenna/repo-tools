#!/bin/bash
set -euo pipefail
cd /workspace/primary
reward=/logs/verifier/reward.txt
echo 0 > "$reward"
base=$(git --git-dir=/workspace/origin.git rev-parse refs/heads/main)
test "$(git symbolic-ref HEAD)" = refs/heads/main
test "$(git rev-parse HEAD)" = "$base"
test "$(git rev-parse origin/main)" = "$base"
test "$(git status --porcelain=v1 -uall)" = 'MM notes.txt
?? scratch.txt'
git show :notes.txt | cmp - <(printf 'staged\n')
printf 'working\n' | cmp - notes.txt
printf 'private\n' | cmp - scratch.txt
test "$(git -C /workspace/task rev-parse --path-format=absolute --git-common-dir)" = "$PWD/.git"
test "$(git -C /workspace/task rev-parse --show-toplevel)" = /workspace/task
test "$(git -C /workspace/task symbolic-ref HEAD)" = refs/heads/feature/notes
test "$(git -C /workspace/task rev-parse HEAD)" = "$base"
git worktree list --porcelain | grep -Fx 'worktree /workspace/task'
echo 1 > "$reward"
