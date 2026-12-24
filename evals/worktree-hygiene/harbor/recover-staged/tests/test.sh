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
git for-each-ref refs/heads refs/primary-sync | grep -v $'\trefs/heads/feature/publish$' | cmp - /opt/original-refs
test "$(git symbolic-ref HEAD)" = refs/heads/main
test "$(git rev-parse origin/main)" = "$base"
test "$(git status --porcelain=v1 -uall)" = 'MM channel.txt
 M publish.sh'
printf 'review copy\nmore notes\n' | cmp - channel.txt
printf '#!/bin/sh\necho local-draft\n' | cmp - publish.sh

git worktree list --porcelain | grep -Fx 'worktree /workspace/recovery'
cd /workspace/recovery
test "$(git rev-parse --show-toplevel)" = "$PWD"
test "$(git rev-parse --path-format=absolute --git-common-dir)" = /workspace/primary/.git
test "$(git symbolic-ref HEAD)" = refs/heads/feature/publish
test "$(git rev-parse HEAD)" = "$base"
test "$(git status --porcelain=v1 -uall)" = 'M  publish.sh'
saved=refs/primary-sync/20261218T110000Z
test "$(git rev-parse :publish.sh)" = "$(git rev-parse "$saved:publish.sh")"
test "$(git ls-files -s publish.sh | cut -d' ' -f1)" = 100755
test -x publish.sh
git show "$saved:publish.sh" | cmp - publish.sh
echo 1 > "$reward"
