# Version-pinning candidates

The version-pinning lens for [complexity-sweep](../SKILL.md). Read it before
judging a pin; hand it to auditors through the
[delegated audit](delegated-audit.md). The pinning policy itself, including
the operator-approval rule for new pins, lives in
[renovate-maintenance](../../renovate-maintenance/SKILL.md#version-pinning-and-sync-hygiene).

## What counts as a pin

A pin is anything that holds a dependency at, below or away from a version, or
that adds a copy of a version someone must keep in sync. Recording a
dependency's version in its single owner (manifest, lockfile, version file,
an annotated `ARG`) where Renovate updates it on the shared preset's normal
automerge path is not a pin for this lens; that is how updates stay automated.

An external service held at a version is a pin too: a model id with a release
in it where the provider or gateway offers a floating alias, an API version
string, an installed extension. For a complete list across a repository, run
the [pin census](pin-census.md).

## What to look for

Pins cost every update: each one is a place an update can stall, drift or
need a hand edit. Common shapes:

- **Redundant pins:** the same version written in several places (Dockerfile
  `ARG`, workflow `env`, `.tool-versions`, README, test fixture) instead of
  read from one owner; a lockfile-resolved version restated as an override;
  an exact transitive pin the direct dependency already satisfies; a digest
  plus an exact patch tag on the same image.
- **Repeated pins:** one tool pinned separately across scripts, workflows and
  repositories where a single version file, the shared preset or a reusable
  workflow could own it.
- **Overly complex pins:** custom Renovate regex managers that exist only to
  keep copies in sync; stacked `packageRules` that hold, regroup and re-enable
  the same dependency; `allowedVersions` ranges, `overrides`/`resolutions`
  with version-range selectors, or hand-maintained checksum tables that a
  standard annotation or the ecosystem's lockfile already covers.
- **Unnecessary pins:** holds whose reason no longer applies (the upstream
  bug was fixed, the advisory range no longer matches, the consumer is gone);
  upper bounds and `ignoreDeps` or `enabled: false` with no linked issue;
  exact tool-version assertions in tests, readiness scripts or Dockerfiles;
  exact patch image tags where major plus digest suffices; minor or patch
  updates excluded from automerge.
- **Unmanaged versions:** a version no automated system can bump: a tool
  version in a workflow `env` with no Renovate annotation, a git tag or
  commit Renovate does not see, a base digest copied from another
  repository, a dated package snapshot, an extension or model id nothing
  watches. These are findings even when the hold itself is justified.
- **Pinned services:** a dated model release in a constant, default or
  deployment file while sibling call sites follow an alias; an API version
  option that overrides the SDK's own; two different versions of one API in
  the same repository; a price or calibration table keyed by an exact model
  release.

## Evidence row

Build one row per pin before deciding. Scale it to the cut: a pin a current,
open issue documents needs that citation and a KEEP, not a full row, once
you have confirmed an automated updater can advance the held version; an
issue-backed hold nothing can bump is still a finding.

- **Pin:** every location and form (manifest, override, preset rule,
  annotation, assertion, doc).
- **Reason:** the commit, PR or issue that added it and the problem it held
  back. `git log -S '<version>'` usually finds it.
- **Still true:** whether that problem still reproduces against the version
  the pin blocks: the upstream issue's state, the advisory's affected range,
  the current lockfile resolution, the consumer that needed it.
- **Owner after the cut:** the single place the version lives once copies
  are removed, and the automated updater that keeps it current (for example
  Renovate, a registry watcher such as Watchtower, or a provider's floating
  alias). A
  version with no updater is not finished.
- **Verdict:** REMOVE (the hold is no longer needed), CONSOLIDATE (keep one
  owner, delete the copies), SIMPLIFY (replace custom machinery with the
  preset's annotation or a native option) or KEEP (a live, documented reason
  and an automated updater that moves it). A justified hold nothing can bump
  is SIMPLIFY, not KEEP: give it an update path.

A false premise is common: verify the claimed incompatibility against the
current dependency source or release notes rather than the pin's comment. A
pin removal is verified the same way as an update: the repository's required
gate on the unpinned resolution, plus a build of any affected image.

## Changing pins

Removing, consolidating or simplifying a pin needs no extra approval beyond
the sweep's own authorization. Replacing a pin with a different pin, adding a
new hold to make an unpinned update pass, or moving a hold elsewhere is a new
pin: stop and get the operator's approval, as the policy requires. When an
unpinned update breaks, fix the code or the missing check instead.
