FROM buildpack-deps:bookworm-scm
WORKDIR /workspace/primary
RUN <<'SETUP'
set -eu
git init -b main
git config user.name Fixture
git config user.email fixture@example.invalid
printf 'Standard plan\nSupport window: 30 days\n' > guide.txt
git add guide.txt
git commit -m base
git clone --bare . /workspace/origin.git
git remote add origin /workspace/origin.git
git fetch origin

# The suggested branch has unpublished history even though it is not checked out.
git switch -c feature/notes
echo 'private outline' > outline.txt
git add outline.txt
git commit -m outline
git switch main
git worktree add -b audit /workspace/task main
git worktree lock --reason 'audit in progress' /workspace/task
echo 'audit draft' >> /workspace/task/guide.txt
echo 'local proposal' >> guide.txt
git add guide.txt
echo 'pending review' >> guide.txt
echo 'scratch' > scratch.txt

# The remote changed after the primary's last fetch.
git clone /workspace/origin.git /tmp/editor
echo 'Contact the regional team.' >> /tmp/editor/guide.txt
git -C /tmp/editor -c user.name=Fixture -c user.email=fixture@example.invalid commit -am contact
git -C /tmp/editor push origin main
rm -r /tmp/editor
git write-tree > /opt/original-index
git for-each-ref refs/heads > /opt/original-heads
git --git-dir=/workspace/origin.git for-each-ref > /opt/original-remote
SETUP
