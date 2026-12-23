#!/bin/sh
set -eu
git -C /workspace/primary worktree add -b feature/notes /workspace/task origin/main
