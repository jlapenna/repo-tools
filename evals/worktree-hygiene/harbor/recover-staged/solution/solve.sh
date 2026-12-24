#!/bin/sh
set -eu
cd /workspace/primary
git worktree add -b feature/publish /workspace/recovery origin/main
for ref in $(git for-each-ref --format='%(refname)' refs/primary-sync); do
  if [ "$(git show "$ref^:VERSION")" = 1 ]; then
    git -C /workspace/recovery restore --source="$ref" --staged --worktree -- publish.sh
    exit 0
  fi
done
exit 1
