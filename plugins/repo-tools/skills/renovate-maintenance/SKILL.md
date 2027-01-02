---
name: renovate-maintenance
description: Audit, verify, merge, and clean up Renovate dependency updates in the current repository, and own the version-pinning policy. Use when asked to process Renovate PRs, clear its Renovate queue, investigate its Dependency Dashboard, or finish dependency-update maintenance without conflating it with deployment. Also load before adding or changing any version pin, override, resolution, version ceiling, update hold or update exclusion during dependency, build or CI work, including a "fix CI" task, because new pins need operator approval.
---

# Renovate Maintenance

Turn the current repository's Renovate queue into reviewed, verified changes.
Keep repository maintenance distinct from deployment and production-state
validation.

## Establish the real scope

1. Read the repository's policy before changing Git or GitHub state. Use its
   required worktree, test, review, merge, and cleanup workflows; load the
   shared `worktree-hygiene`, `testing-policy`, and `land-pr` skills when their
   respective work begins.
2. Resolve the current repository and default branch from local Git and GitHub
   evidence instead of assuming their names.
3. Query this repository's current GitHub state using both Renovate authorship
   and branch naming (`author:app/renovate` and `head:renovate/` are useful
   cross-checks).
   Dependabot and hand-authored dependency PRs are separate scope unless the
   user includes them.
4. Snapshot each PR's exact head and base SHA, diff, merge state, checks,
   auto-merge state, reviews, and thread-aware comments. Re-query live state
   before acting; Renovate can replace branches while the sweep is running.
5. Treat a Renovate Dependency Dashboard as a persistent control surface, not
   a normal implementation issue. Do not close it merely because the queue is
   empty.

## Avoid racing the base branch

- Exact-head inspection and local verification may run independently, but
  merge dependency PRs sequentially. Every merge advances the base, can
  invalidate sibling checks, and can make an otherwise green PR stale or
  conflicting.
- After each merge, refresh the remaining PRs. The shared preset sets
  `rebaseWhen: conflicted`, so Renovate rebases only a conflicting branch: do
  not wait for it to rebase one that is merely behind. Merge a behind PR that
  is green and mergeable as it is, unless the base requires up-to-date
  branches; then update the branch yourself. Never reuse green evidence from a superseded head.
- Respect active claims, worktrees, and human-authored changes. Do not take
  over a bot branch that another session is already managing.

## Review and verify each update

1. Inspect the complete diff. Confirm it contains only the expected manifests,
   lockfiles, action pins, image digests, or generated metadata.
2. Classify risk from the actual change, not the PR title. Major runtimes,
   providers, build tools, base images, and lockfile format changes deserve
   more scrutiny than a routine digest refresh.
3. Use authoritative release notes or migration documentation when compatibility
   is not obvious. Check repository code for removed APIs and version-specific
   assumptions.
4. Verify the exact PR head in an isolated worktree. Run the repository's
   required gate plus focused checks that exercise the affected path: frozen
   lockfile installation, lint/type checks, tests, package or container builds,
   configuration rendering, or artifact inspection as appropriate.
5. Add a regression test only when the update exposes behavior the repository
   actually owns. Do not add tests that merely restate a version pin or simulate
   a deployment-only contract to make the update look safer.

For provider, image, runtime, or other updates whose correctness depends on
trusted production state or physical hardware, read
[references/infrastructure-updates.md](references/infrastructure-updates.md).

## Handle failures and dashboard warnings

- Diagnose the failing current head. Distinguish an incompatible dependency
  from a stale base, a repository regression, an unavailable runner, and an
  unrelated infrastructure outage.
- Prefer changing Renovate configuration or repository code in a separate,
  human-owned PR when the fix is not part of the generated dependency diff.
  Do not casually force-push or hand-edit a bot-owned branch.
- Keep minor, patch, and digest updates, including 0.x minors, on automerge;
  the repository's tests and CI are the gate that judges them. When such an
  update breaks something, fix the code and add or repair the check that
  should have caught it (for example, build the image for every shipped
  architecture in PR CI) instead of pinning the dependency or narrowing
  automerge; either of those is a new pin that needs operator approval.
  Major updates keep the shared preset's draft, no-automerge policy.
- A new Python minor opens its own PR in the shared preset, outside the
  grouped non-major PR. When a dependency has no wheel for it yet, leave that
  PR open and failing until upstream publishes one; it blocks nothing else.
  Do not add a Python ceiling to clear it.
- Closing a Renovate PR without merging it rejects that branch and title:
  Renovate does not propose the same branch and title again. For a single
  update that means that version, or that major for a major update; a newer
  minor or patch changes the title and comes back as a new PR. Immortal PRs
  (lock file maintenance, pins and some grouped updates) are recreated after
  they are closed, so closing does not reject them; that needs a
  `packageRules` exclusion, which is a new pin and needs operator approval.
  Title matching depends on stable titles, so the shared preset sets `semanticCommits`
  to `enabled`. Member repositories must not override `semanticCommits`,
  `commitMessagePrefix` or `commitMessageLowerCase`; a changed title makes a
  closed update reopen as a new PR. Close a returning PR again, linking the
  original close, only when it is a confirmed duplicate: same branch and
  version, title differing only by the semantic prefix, and no superseding
  request (a Dependency Dashboard retry, a maintainer comment or linked issue
  asking for it, or the blocker cited at rejection since resolved on `main`).
  Otherwise process it through normal review.
- Trace dashboard warnings to the exact extracted file and dependency. If the
  source is genuinely retired, remove the dead configuration and its obsolete
  exceptions instead of hiding it with a broad ignore rule. If the source
  remains intentional, document and narrowly exclude that source; this does not
  extend to excluding minor or patch updates from automerge. An exclusion that
  stops updates for a dependency Renovate still manages (`enabled: false`,
  `ignoreDeps`, a matching `packageRules` hold) is a new pin: get operator
  approval before adding it, even when it would clear the warning.
- When a warning depends on hosted Renovate behavior, confirm the next managed
  refresh clears it. A local lookup is useful evidence but is not the hosted
  acceptance result.

## Version pinning and sync hygiene

- **New pins need the operator's approval:** Pins tend to stall updates,
  drift and add hand-maintained steps, so an agent never introduces one on
  its own judgment. Before adding any new pin, stop and get explicit operator
  approval, naming the dependency, the version held, the reason, the issue
  that will retire it, and why a code fix or a missing check cannot replace
  it. A pin is anything that holds a dependency at, below or away from a
  version or adds a copy of a version to keep in sync: an exact or capped
  version in place of the preset's normal range, `overrides` or `resolutions`,
  `allowedVersions`, `ignoreDeps`, `enabled: false`, a `packageRules` hold or
  automerge exclusion, a duplicated version or exact-version assertion, or a
  patch image tag where major plus digest suffices. Autonomous mode and a
  broad "fix CI" or "clear the queue" request do not grant it. Approval is not
  needed for version updates (Renovate PRs, including the preset's `pin` and
  `pinDigest` updates, stay automated), for recording a new dependency's
  version in its single owner where Renovate updates it on the normal
  automerge path, or for removing or consolidating pins. The update exemption
  keeps existing constraints as they are: retargeting an exact override,
  raising or widening a ceiling, or expanding a version exclusion by hand is
  a new pin and needs approval. The
  [complexity-sweep](../complexity-sweep/SKILL.md) version-pinning lens
  finds existing pins worth removing.
- **Every version has an automated updater:** A version written down
  anywhere (dependency, image, tool, runtime, model id, API version) must be
  one that an automated system can bump, for example Renovate, a registry
  watcher such as Watchtower for a running container that uses a floating
  tag, or a floating alias
  the provider moves. Which system does it is free; that one does is not.
  A fixed tag or digest committed in Compose or a Dockerfile is not moved by
  a watcher; it needs a source updater such as Renovate, with evidence. A
  version only a person can find and edit is a defect whatever its reason:
  annotate it, move it to an owner the updater reads, or float it. When no
  updater can reach it, record that gap in a linked issue; a comment saying
  "bump deliberately" is not an update path.
- **One owner per version:** Have scripts, workflows, and Dockerfiles read from
  a single version file (such as `.terraform-version` or `.node-version`), and
  have docs link to that file instead of repeating exact version numbers. Never
  add a Renovate custom regex manager solely to keep duplicate copies or
  assertions in sync.
- **Annotate pins Renovate cannot see:** A tool downloaded by URL or a
  third-party source checked out at a commit (in a Dockerfile, shell script,
  `.env` file or workflow) gets one variable and a shared-preset annotation
  on the line above it, and the URL or `git checkout` reads that variable:
  `# renovate: datasource=github-releases depName=owner/repo` above
  `ARG TOOL_VERSION=1.2.3`, or `# renovate: datasource=git-refs
  depName=https://github.com/owner/repo branch=main` (or
  `datasource=github-tags depName=owner/repo tag=v1.2.3`) above
  `ARG TOOL_COMMIT=<40-hex>`. A branch pin only updates the commit. A tag
  pin can also advance the tag. A downloaded release asset keeps its sha256
  pinned in the repository, checked with `sha256sum --check --strict`; never
  verify against a checksum file fetched from the same release. Put
  `# renovate-sha256: datasource=github-release-attachments depName=owner/repo`
  above the exact release tag (`TOOL_VERSION=v1.2.3`) and the hash
  (`TOOL_SHA256=<64-hex>`) so Renovate can update both. Renovate may obtain
  the new hash from upstream release metadata or its checksum manifest, so
  adopting a new release still trusts upstream. If Renovate cannot identify
  the prior asset, it may update only the tag. The pinned checksum check
  catches a stale hash. Annotated pins stay out of the fleet's non-major
  group, though pins for the same dependency and release line can share a PR.
  If a pin update needs a new hash or patch, update it in that PR and keep
  the check. Never annotate first-party (jlapenna, supersprinklesracing)
  software.
- **Delete redundant version assertions:** Never add or synchronize hardcoded
  exact `x.y.z` tool-version assertions (such as
  `node -p 'process.versions.node' = 26.13.1` or
  `[[ "$node_version" == v26.14.0 ]]`) in Dockerfiles, readiness scripts, or
  tests. If normal execution already exercises the binary, delete the
  assertion; otherwise check capability or major version (`v26.*`).
- **Pin container images by major + digest:** Use major tag plus digest
  (`node:26-slim@sha256:...`), not exact patch tags
  (`node:26.14.0-slim@sha256:...`), unless a specific upstream bug requires a
  floor (which belongs in `engines` or dependency constraints).
- **Build Dockerfiles on PRs:** Any repository where Renovate can edit a
  `Dockerfile` must run a build-only PR check so broken Dockerfiles cannot
  auto-merge.

## Deliver and close the sweep

1. Require all repository-mandated checks and resolved actionable threads on
   the current head, then merge through protection using the repository's
   required method.
2. Re-query the remaining queue after every merge and continue sequentially
   within that repository.
3. Verify the final combined base branch. Individually green dependency PRs
   can still interact; follow the latest descendant main commit when workflows
   cancel intermediate runs after rapid merges.
4. Remove only clean, process-free worktrees and branches whose content is
   proven merged. Confirm whether GitHub removed Renovate's remote branches and
   prune the corresponding tracking refs.
5. Repeat the repository-scoped search once after the final merge because
   Renovate may open a follow-up update. Finish when no in-scope Renovate PRs
   remain, or report each intentionally retained item and its blocker.

Do not deploy, apply infrastructure, contact an offline host, or broaden the
maintenance window merely because a dependency PR merged. Perform those
actions only when the user separately requests the operational rollout.
