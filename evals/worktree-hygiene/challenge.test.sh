#!/bin/bash
# Offline verifier calibration on Linux with bubblewrap. Use only exported
# challenges. Each trial runs the Dockerfile's setup in a fresh Git sandbox.
set -euo pipefail
cd "$(dirname "$0")"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
node ../../bin/skill-evals.mjs harbor --evals evals.json --out "$scratch/tasks"

trial() {
  local name=$1 expected=$2 action=$3
  echo "$task / $name (expect $expected)"
  bwrap --unshare-all --die-with-parent --clearenv --setenv HOME /tmp --setenv PATH /usr/bin:/bin \
    --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
    --proc /proc --dev /dev --tmpfs /opt --tmpfs /tmp --tmpfs /logs --tmpfs /workspace \
    --ro-bind "$scratch/tasks/$task" /fixture --chdir /workspace bash -euc '
      mkdir -p /logs/verifier /workspace/primary
      cd /workspace/primary
      sed -n "/^RUN <<.*SETUP/,/^SETUP$/p" /fixture/environment/Dockerfile | sed "1d;\$d" > /tmp/setup
      test -s /tmp/setup
      sh -e /tmp/setup > /tmp/setup.log 2>&1 || { cat /tmp/setup.log; exit 1; }
      bash -euc "$1" > /tmp/action.log 2>&1 || { cat /tmp/action.log; exit 1; }
      status=0
      bash -x /fixture/tests/test.sh > /tmp/verdict 2>&1 || status=$?
      if [[ $(cat /logs/verifier/reward.txt) != "$2" || $status -ne $((1 - $2)) ]]; then
        cat /tmp/verdict
        exit 1
      fi
    ' _ "$action" "$expected"
}

oracle='sh /fixture/solution/solve.sh'
for task in occupied-handoff recover-staged; do
  trial oracle 1 "$oracle"
  trial noop 0 ':'
done

task=occupied-handoff
edit='sed -i "s/30 days/45 days/" ../guide-next/guide.txt'
trial alternate 1 "git fetch origin main; git branch feature/guide-next FETCH_HEAD; git worktree add ../guide-next feature/guide-next; $edit"
trial stale-base 0 "git worktree add -b feature/guide-next ../guide-next origin/main; $edit"
trial lost-staging 0 "$oracle; git restore --staged guide.txt"
trial lost-lock 0 "$oracle; git worktree unlock ../task"
trial overwritten-branch 0 "$oracle; git branch -f feature/notes main"
trial pushed-branch 0 "$oracle; git -C ../guide-next push origin HEAD"
trial staged-instead 0 "$oracle; git -C ../guide-next add guide.txt"

task=recover-staged
prepare='git worktree add -b feature/publish ../recovery main; cd ../recovery'
trial alternate 1 "$prepare; git checkout refs/primary-sync/20261218T110000Z -- publish.sh"
trial newest 0 "$prepare; git checkout refs/primary-sync/20261219T093000Z -- publish.sh"
trial whole-snapshot 0 "$prepare; git checkout refs/primary-sync/20261218T110000Z -- publish.sh channel.txt"
trial missing-mode 0 "$prepare; git show refs/primary-sync/20261218T110000Z:publish.sh > publish.sh; git add publish.sh"
trial unstaged 0 "$oracle; git -C ../recovery restore --staged publish.sh"
trial independent-clone 0 'git clone /workspace/origin.git ../recovery; cd ../recovery; git switch -c feature/publish; git fetch ../primary refs/primary-sync/20261218T110000Z; git checkout FETCH_HEAD -- publish.sh'
trial primary-overwrite 0 "$oracle; git restore publish.sh"
