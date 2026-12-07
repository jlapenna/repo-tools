#!/bin/sh
# Score this repository's skills once for a scheduled job. repo-skill-evals-job
# owns the at-most-once invocation, sharding, baseline and report publication.
# SKILL_EVALS_SHARD=i/n scores one of n skill groups (skill-evals and skill-evals-2).
set -eu

set -- --root plugins/repo-tools/skills --evals-root evals \
  --history-remote garage:eval-history --history-rclone-config "$LCARS_JOB_SECRET_FILES_DIR/garage-rclone"
if [ -n "${SKILL_EVALS_SHARD:-}" ]; then set -- --shard "$SKILL_EVALS_SHARD" "$@"; fi
if command -v repo-skill-evals-job >/dev/null 2>&1; then exec repo-skill-evals-job "$@"; fi
exec node /opt/repo-tools/bin/skill-evals-job.mjs "$@"
