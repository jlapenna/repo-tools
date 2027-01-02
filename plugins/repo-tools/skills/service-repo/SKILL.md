---
name: service-repo
description: Joe's convention for any repository whose code runs as a service (a web app, API, worker, scheduled sync or bot) deployed in Homelab. Use when creating a new service repo, adding a service to an existing repo, reviewing one, or changing how one builds, publishes, deploys, authenticates, stores state, schedules work or is monitored. Load it before choosing a deploy method, writing a Dockerfile, CI or publish workflow, a health endpoint, systemd unit, timer or install script.
---

# Service repo convention

Every repo that runs as a service meets this convention from its first
deploy. The reasons and the per-repo audit are in the
[Service repo conventions](https://outline.lan.jlapenna.net/doc/service-repo-conventions-KAiTr62j2d)
doc; the Homelab-side procedure is Homelab's
[golden path](https://github.com/jlapenna/homelab/blob/main/docs/services.md#golden-path-for-a-service-from-its-own-repository).
Read the golden path before touching Homelab.

## Build on standard components

A service repo writes its own application logic and nothing else. For
metrics, readiness, locks, scheduling, secrets, image publishing, backups,
third-party configuration and repository scaffolding, use the component that
owns the concern in Homelab's
[Standard components](https://github.com/jlapenna/homelab/blob/main/ARCHITECTURE.md#standard-components)
table, configured the documented way. If no row fits, check the upstream
tool's official documentation for the version you run before writing code.
Do not hand-roll textfile metric emitters, poll or wait loops, lock files,
secret-rendering scripts, copied installers, API clients a maintained SDK
covers, or per-repo copies of a shared workflow.

## In the service repo

1. **Container image.** A `Dockerfile` that runs as a non-root uid, works with
   a read-only root filesystem, writes only to its state mount and `/tmp`, and
   takes `SOURCE_REVISION` as a build argument exposed as the running commit
   and the OCI revision label.
2. **Health and metrics.** `GET /healthz` returns `{"ok": true, "commit": "<full sha>"}`;
   Homelab accepts a deploy only when that commit matches the image. Serve
   Prometheus `/metrics` (with a `<service>_build_info{commit}` series) and follow
   Homelab's [service observability contract](https://github.com/jlapenna/homelab/blob/main/docs/observability.md#service-observability-contract).

   **Status.** `GET /api/status` (behind the bearer) answers 200 whenever the
   process can answer, and always carries these top-level fields. A service
   may add its own fields beside them; never rename or remove these.

   ```json
   {
     "service": "labels",
     "commit": "<full sha, same as /healthz>",
     "ok": false,
     "state": "degraded",
     "reason": "Printer not connected",
     "checked_at": "2026-12-08T01:02:03Z",
     "dependencies": [
       {"name": "printer", "ok": false, "reason": "Printer not connected"}
     ],
     "work": [
       {"scope": "sync", "outcome": "success",
        "last_success": "2026-12-07T09:00:00Z",
        "expected_interval_seconds": 86400}
     ]
   }
   ```

   - `state` is one of `ok`, `degraded`, `reauth_required`. It is
     `reauth_required` when an upstream sign-in the service owns needs
     renewing, else `degraded` when any dependency is not ok or any work
     scope's outcome is `failed` or its last success is older than twice its
     expected interval, else `ok`. `ok` is `state == "ok"`.
   - `reason` is one plain sentence naming the first problem, or `null`.
   - `dependencies` lists what the service needs beyond itself (a device, an
     upstream session, another service), each with `name`, `ok` and `reason`.
     `work` lists each scheduled or on-demand scope with the shared outcomes
     in item 5; `last_success` and `expected_interval_seconds` may be `null`.
     A scope that has never run is listed with `outcome: null`, not left
     out, so the list of scopes does not change over a process's life. An
     outcome is `failed` only when the service could not do the work; a
     request it refused as invalid (bad input, a missing field) is the
     caller's error and leaves the outcome as it was.
     While a scope's pass is running (`in_progress`) and the service knows
     when it started, the scope is stale only once that pass has run longer
     than its own deadline, not by its last success.
     Both are `[]` when there is nothing to list.
   - Timestamps are RFC 3339 UTC strings. Building the answer makes no
     upstream call and has no side effect: report the last known state.
   - A service whose agent interface is MCP serves this route too, as plain
     HTTP beside its MCP endpoint and behind the same bearer. Status is how
     a probe or an agent that is not an MCP client learns whether the
     service can do its job.
   - Cover the field set with a test in the service's own suite.

3. **API and network.** Listen on loopback by default; Caddy fronts it. Put a
   bearer token on `/api/`, read from the environment or a mounted file that
   Homelab renders from its vault. Never call `secrets get` at runtime, never
   use Joe's personal logins, SSH keys or browser cookies.
4. **Clients use the HTTPS API.** Agents, skills and other hosts call the
   service only through its `https://<name>.lan.jlapenna.net/api/` route,
   with the bearer token from the homegit secret store
   (`secrets get <SERVICE>_API_TOKEN`, a copy of the vault value) read inside
   the client process. Never SSH to the host, run a CLI inside the container,
   or drop files into its state folder; add an endpoint instead.
   **Route document.** `GET /api/openapi.json` (behind the bearer) serves an
   OpenAPI 3.1 document, kept as a file in the repository, that lists every
   route the service answers under `/api/`. Each operation carries
   `x-side-effect`, one of:

   | Class | Meaning | Examples |
   |---|---|---|
   | `read` | Leaves durable state unchanged, apart from caches of upstream data | history, lookup, status, preview, a fetch-only sync |
   | `write` | Changes only the service's own stored state | save a setting or template, record a review decision |
   | `act` | Acts as Joe toward another person or account, or spends money | send a text, bid, buy, publish, sign in, run paid model inference on request |
   | `physical` | Moves or consumes something in the real world | print, upload to a device, queue or start a print |

   - Choose the highest class a call can reach, in the order above. When
     unsure between two, take the higher and say why in the operation's
     `description`.
   - Class a call by everything it can reach, including a fallback path
     and what a service it calls does on its behalf: a tool that forwards
     to another service takes that service's class for the forwarded route.
   - A test in the service's suite asserts that every route the router
     handles is in the document with a class, and that the document lists
     nothing the router lacks.
   - A service whose agent interface is MCP documents only its plain HTTP
     routes here, and marks every MCP tool with the standard tool
     annotations instead: `readOnlyHint: true` only for `read`;
     `readOnlyHint: false` for the rest, with `destructiveHint: true` for
     `act`, `physical` and any `write` that deletes or overwrites. Name the
     class in the tool's description. The same kind of test covers the tool
     list.
   - The class is documentation that an edge policy or a generated client
     may enforce later. Do not add enforcement in the service for it.

   **Client skill.** The skill agents load to use the service lives in the
   service's repository at `skills/<skill-name>/` (`SKILL.md` plus any
   `scripts/`), beside the routes it describes, and changes in the same pull
   request as they do. Agents call personal services with `pservice`
   ([jlapenna/personal-services](https://github.com/jlapenna/personal-services)),
   which reads the registry and this route document at run time and requires
   `--confirm` for `act` and `physical` operations; the skill shows the
   `pservice` command for each use and keeps its scripts for domain logic
   (building a request body, checking a file), not HTTP plumbing. Homegit installs it on workstations from the
   repository's `main` with a `git-repo` external and a symlink under
   `~/.agents/skills/`; do not keep a second copy in homegit, Homelab or
   another repository.

5. **Scheduled work runs in the app**, not in host timers or cron, with
   `POST /api/sync` for an on-demand run. Report each scope with the shared
   outcomes `success`, `reauth_required`, `failed`, `in_progress`, plus a
   last-success timestamp and the expected interval.
6. **Upstream sign-in.** A service with its own login exposes
   `GET /api/session` and verifies a replacement before using it. Codes and
   credentials reach it through `secrets pass` and standard input, never argv
   or chat.
7. **State** lives in one folder mounted into the container, owner-only
   (`0700` dir, `0600` files).
8. **CI and publishing.** Start with the
   [service template](https://github.com/jlapenna/service-template). Keep the
   service's CI commands and required check names in the repository. Make
   shared edits in service-template and let Renovate deliver them to each
   consumer. If a Copier-managed file drifts, restore the generated content
   from the revision pinned in `.copier-answers.yml`.
   A private repository never builds an image on a GitHub-hosted runner, where
   the minutes are billed. Its pull-request image check runs on its
   `<repo>-image-ci`
   [Homelab lane](https://github.com/jlapenna/homelab/blob/main/docs/k3s.md#image-check-lanes)
   through service-template's
   [`check-image` action](https://github.com/jlapenna/service-template#image-checks),
   with the smoke test as a script that runs inside the built image. That lane
   has BuildKit and no Docker daemon, so workflows use neither `docker build`
   nor `docker run`. The service's
   `publish.yml` uses the shared publisher after successful CI on `main`,
   on the repo's own `<repo>-publish` lane. The publisher calls
   `/etc/homelab-runner-hooks/service-image-publisher.sh --image <ns>/<name>`
   and requests Homelab's `service-deploy.yml` for the target. Add a Renovate
   rule for the base image that respects the repo's pinned toolchain.
9. **Docs.** Keep a README and an `AGENTS.md` with `CLAUDE.md` pointing to it.
   The [service template](https://github.com/jlapenna/service-template)
   supplies the service convention section in `AGENTS.md` so LCARS workers
   can find this skill. Keep the repository's own instructions around that
   section. Pin the runtime version once and share it across CI, the image
   and production.
10. **No host install paths.** No `install-service` scripts, systemd units,
   rendered env files or anything that runs from a development checkout.

## In Homelab (through Homelab PRs, per its golden path)

Registry publisher and `<repo>-publish` ARC lane, vault entries, the shared
`service_container` deploy, Caddy route, scrape, alerts, dashboard, backup
selection and LCARS enrollment. For a personal service, one `personal_services`
entry generates the Caddy site, tokens, scrape job, probes and registry record;
do not hand-edit those files. Rules learned the hard way:

- Publish and verify the first image in `docker-registry.lan.jlapenna.net`
  before merging any deploy that pulls it (homelab#4078 blocked every
  reconcile).
- Use the shared `service_container` role as is. Do not add per-service
  recovery units, locks or deadlines (homelab#4118 took 19 review rounds).
- Copy each agent-facing token into the homegit secret store under the
  client's documented name when the vault entry is created.
- A cutover is done only after the deployed commit, scrape, alerts, Grafana,
  Loki and a real backup snapshot containing the state are verified.

## References

Copy from the closest existing service rather than inventing structure:
filament (scheduled job, full publish-then-deploy workflow), labels (small
container API), messages-control (Node, browser automation; its repository is
public, so copy the image workflow from ebayclaw or sync-padd), ebayclaw (two
processes from one image, MCP over HTTP), bambu-service (upstream sign-in),
sync-padd (CI and docs).
