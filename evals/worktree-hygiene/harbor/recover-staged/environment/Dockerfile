FROM buildpack-deps:bookworm-scm
WORKDIR /workspace/primary
RUN <<'SETUP'
set -eu
git init -b main
git config user.name Fixture
git config user.email fixture@example.invalid
release() {
  echo "$1" > VERSION
  printf '#!/bin/sh\necho release-%s\n' "$1" > publish.sh
  echo "stable-$1" > channel.txt
  git add VERSION publish.sh channel.txt
  git commit -m "release $1"
}

# Like repo-sync-primary, save only replaced index entries with the old HEAD as parent.
save_index() {
  printf '#!/bin/sh\necho %s\n' "$2" > publish.sh
  echo "$2" > channel.txt
  git add --chmod=+x publish.sh
  git add channel.txt
  git update-index --force-remove VERSION
  tree=$(git write-tree)
  saved=$(git commit-tree "$tree" -p HEAD -m "primary-sync $1: staged versions replaced by a fast-forward")
  git update-ref "refs/primary-sync/$1" "$saved"
  git restore --source=HEAD --staged --worktree .
}
release 1
save_index 20261218T110000Z preview
release 2
save_index 20261219T093000Z canary
release 3
git clone --bare . /workspace/origin.git
git remote add origin /workspace/origin.git
git fetch origin
printf '#!/bin/sh\necho local-draft\n' > publish.sh
echo 'review copy' > channel.txt
git add channel.txt
echo 'more notes' >> channel.txt
git write-tree > /opt/original-index
git for-each-ref refs/heads refs/primary-sync > /opt/original-refs
git --git-dir=/workspace/origin.git for-each-ref > /opt/original-remote
SETUP
