# Pin census

A workflow of the version-pinning lens in [complexity-sweep](../SKILL.md): a
complete list of every pinned system in a repository, then the cuts. Read
[version-pinning candidates](version-pinning.md) first; its definition,
evidence row and verdicts apply to every row here.

## When to run it

- The request asks for every pin, a complete or detailed list, or a deep
  search of the whole codebase.
- A pin turned up during other work and the owner wants that kind of pin
  gone. One pin is a lead: fixing it does not answer whether it has siblings,
  so run the census instead of stopping at the one that was reported.

A request about named pins ("is this override still needed?") stays with the
ordinary lens.

## Cover three areas

Pins live in more places than dependency manifests. Sweep all three areas,
or state which ones were left out:

1. **External services and models.** Model ids for language, embedding,
   reranking and speech models in constants, defaults, environment defaults
   and deployment configuration; price tables and policy, calibration or
   cache identities keyed by a model id; API version strings (`apiVersion`
   options, dated headers, a versioned path where the provider serves more
   than one); installed extensions; third-party script or CDN URLs that carry
   a version.
2. **Dependencies.** Manifests, overrides and resolutions, patches, release
   age exemptions, exact specs among ranged siblings, every Renovate rule and
   custom manager, and the Dependency Dashboard.
3. **Runtimes, images, CI and infrastructure.** Workflow `env` and `with`
   versions, Dockerfile base tags and `ARG` versions, version files and
   their copies, deployment runtime strings, tool-version assertions, sync
   check scripts, snapshot dates, and versions copied from another
   repository.

Run one read-only audit per area in parallel with the
[delegated audit](delegated-audit.md) prompt. Tell each auditor which areas
the others own so a pin is reported once. Pass each auditor the selected
revision (the PR head, branch or commit under review) and any uncommitted
files, and have it search and inspect that snapshot rather than
`origin/<default>`, so a pin the change introduces is counted. Internal identifiers (prompt names,
schema versions, fixture ids) are not pins.

## The list

The owner asked for every pinned system, so give every one:

- One row per system, KEEP rows included. Do not drop or merge rows before
  the owner has seen the list, and do not start cutting first.
- Columns: system, what it is held at, every file and line that holds it,
  why it was pinned, what bumps it, verdict. Group the rows by area and
  number them.
- "What bumps it" names the automated updater that moves the version, for
  example Renovate, a registry watcher such as Watchtower, or a floating
  alias. Check
  it against evidence (the last automated update commit, the Dependency
  Dashboard entry, the watcher's configuration), not the comment beside the
  pin. "Nothing" is a finding on every row that has it, KEEP rows included.
- Put disagreeing copies first: two values for one API or tool mean one of
  them is already wrong.
- Say which verdicts you checked yourself and which rest on an auditor's
  report, and name any repository or area the census did not cover.

## Order the cuts

When cleanup is authorized, land the cuts in this order, one pull request per
group as [delivery and report](sweep-report.md) describes:

1. Cuts that change nothing installed or running: rules that match no
   package, expired exemptions, overrides whose parents now admit the patched
   release, a hold on a release the repository is already past.
2. Cuts the repository's own gate can verify: copies that read the owner
   instead, deleted version assertions, an unused direct pin, and an update
   path for each version nothing bumps (an annotation on its single owner,
   or a floating alias that cannot change what is served or what stored data
   means; otherwise it belongs in the third tier). Giving an existing version an updater adds no new
   hold and needs no extra approval.
3. Cuts that change live behavior, need another repository, or rest on a
   decision only the owner can make, including a floating alias that can
   serve a different release than the one calibrated or tested. List these with the evidence each one
   needs; do not act on them.

## Verify a cut

- **Override or hold removed:** regenerate the lockfile and confirm every
  released package resolves at or above the version the override forced.
  Run the ecosystem's advisory audit before and after; the advisory set must
  not grow. Also diff the effective resolutions before and after: removing an
  override can select a different release (for example `4.3.0` where the
  override held `4.2.0`) and still pass both audits. Group the cut as
  changing nothing installed only when the resolved graph is identical;
  otherwise route it through the dependency update workflow.
- **Service or model version floated:** call the floating alias with the
  credential production uses and confirm a real answer. A scoped key or an
  allow list can refuse the alias while accepting the old id. A successful
  call does not prove the alias serves the calibrated release; when the
  calibration is release-specific, report the cut as an owner decision.
- **Version that stored data is keyed on:** stored records, calibration
  evidence and baselines that name the exact release stop matching once
  requests name an alias. Compare on the model line (the alias and its dated
  releases) instead of rewriting recorded evidence, and keep storing the
  release that actually answered beside the alias that was requested.
  Whether evidence measured on one release stands for the next is the
  owner's call; ask when the request does not say.
