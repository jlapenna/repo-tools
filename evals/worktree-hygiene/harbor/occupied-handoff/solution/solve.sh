#!/bin/sh
set -eu
cd /workspace/primary
git fetch origin
git worktree add -b feature/guide-next /workspace/guide-next origin/main
sed -i 's/Support window: 30 days/Support window: 45 days/' /workspace/guide-next/guide.txt
