# Standard-component candidates

The standard-components lens for [complexity-sweep](../SKILL.md). Read it
before judging hand-rolled infrastructure; hand it to auditors through the
[delegated audit](delegated-audit.md).

## What to look for

Repository code that does a job a maintained component already does: the
platform the repository already runs, an upstream tool's own mode, or a
well-known maintained tool. The cost is a second implementation of a solved
problem that the repository must test, secure and keep current. Common shapes:

- **Textfile or hand-written metric emitters** that derive success, freshness
  or counts from logs, exit codes or another API. The owning application's
  metrics endpoint, a standard exporter or the init system's unit metrics
  usually own that.
- **Poll, wait and retry loops** around a tool that has its own wait or
  readiness mode (for example `docker compose up --wait`, `kubectl wait`,
  `kubectl rollout status`, Helm's wait, a blocking `systemctl start`).
- **Start-then-poll triggers**: start something asynchronously, then poll
  for its result, where a blocking call or an event trigger exists.
- **Custom locks**: lock files, `flock` wrappers, stale-lock cleanup or lock
  inspection where the tool has its own lock and retry option, or where one
  service-manager unit per operation already serializes it.
- **Copied installers and hand-rolled tool downloads** that re-implement an
  upstream installer, package, Helm chart or configuration-management module.
- **Regex-parsed tool output** where the tool offers structured output
  (`--json`, `-o json`, `output -json`, a machine-readable callback).
- **Hand-rolled protocol clients**: registry, S3, cloud or service API clients
  written against raw HTTP when a maintained SDK, CLI or provider exists.
- **Secret-rendering scripts** that splice, decrypt or template secrets where
  the secret store's own delivery and the consumer's file-based secret option
  (`*_file`, mounted files) suffice.
- **Imperative configuration of third-party services** that their Terraform
  provider or declarative API can own.
- **Per-repository copies of shared workflows or scaffolding** that a reusable
  workflow, template or generator with a check mode can own.
- **Shelling out from configuration management** (`command:` or `shell:`
  running `docker`, `kubectl`, `systemctl`, `getent`, `cat`) where an
  installed module does the same thing idempotently.
- **Hand-written metric exposition** inside a service instead of the
  language's official Prometheus client.
- **Hand-written log shippers** (tail, rotate, batch, push) where the existing
  log agent has a file source and sink.
- **Per-rule suppression joins** repeated across alert rules where the alert
  router's inhibition or silences own maintenance suppression.
- **Regex edits of tracked configuration** to register targets or hosts where
  the consumer supports file- or inventory-based discovery.
- **Vendored binaries and upstream `install.sh` runs** where a package
  repository or a dependency-bot-managed pinned release exists.

Name-pattern and content scan for leads:

```text
name:    emit|metrics?|textfile|wait|poll|retry|lock|install|render|sync|publish|probe|check-
content: \.prom\b|while .*sleep|until .*sleep|flock|\.lock\b|curl .*\|\s*(sh|bash)|grep -o|awk .*\$[0-9]|sed -n .*s/
```

Hits are leads, not verdicts. Read the purpose and callers first.

## Verify a replacement

Name a replacement only after confirming it does the whole job:

1. Read the component's official documentation for the version the repository
   actually runs, not the latest release. Record the URL, the version and
   where that version is pinned or observed (lockfile, image tag, a
   `--version` output on the running host).
2. Map each behavior the script provides (inputs, outputs, failure semantics,
   timeouts, idempotence, security boundary) to a documented feature. A
   behavior with no mapping is either the local remainder (SHRINK) or proof
   the replacement does not fit (KEEP).
3. Prefer a component the repository or its platform already runs over adding
   one. A new service needs its own operating cost in the comparison.
4. Separate verified facts from judgment. Do not name a component whose fit
   you have not confirmed from its documentation or existing configuration.

## Verdicts

- **REPLACE**: a standard component does the job. Name it exactly (module,
  resource, flag or feature) with the evidence above.
- **SHRINK**: a standard component covers most of it; name the small local
  logic that remains and why nothing standard owns it.
- **KEEP**: the logic is genuinely local. Say why in one line.
- **DELETE**: dead or superseded. Show the evidence: no live caller, or the
  component that already replaced it. Apply the
  [retirement evidence](retirement-evidence.md) bar to deployed or external
  consumers.

Group near-duplicates (several scripts doing the same job differently): they
are the strongest REPLACE and SHRINK candidates, and one owner retires them
all. For each recurring pattern, name the one component that should own it.

Example findings from one infrastructure repository's review: textfile
emitters for backup and maintenance jobs replaced by service-manager unit
metrics and the backup tool's own Prometheus output; readiness loops replaced
by `docker compose up --wait`; a hand-written registry client replaced by
`crane`; per-repository publish workflows replaced by one reusable workflow
with a generator check mode; dozens of `command: kubectl`/`docker` tasks
mapped to configuration-management modules, with the new collection's
dependency cost recorded as an adoption decision rather than assumed.

## Change and verify

Configure the replacement the documented way; do not wrap it in a new script,
timer or emitter. Remove the script with its callers, tests and docs. Keep
tests only where the repository's conventions cover the new configuration
(for example a rule linter, a check-mode run or a plan). Verify through the
real consumer: the job still runs, its signal still arrives and its alerts
still load. Source checks alone do not prove a deployed replacement works.
