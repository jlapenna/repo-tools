# repo-tools

General repository-management commands, independent of Agent LCARS.

The package owns worktree safety, process inspection, CI monitoring, shared
repository tooling, and provider-neutral GitHub App identity helpers. Agent
LCARS-specific session, dispatch, and runtime behavior remains in Agent LCARS.

See [ARCHITECTURE.md](ARCHITECTURE.md) for component and consumer boundaries,
and [docs/README.md](docs/README.md) for the documentation index.

Repository-agnostic guidance for deciding which tests and checks earn their
cost is in the [testing-policy skill reference](plugins/repo-tools/skills/testing-policy/references/testing-policy.md).

## ESLint plugin and baseline

`@jlapenna/repo-tools/eslint` is the single maintained implementation of the
fleet's Nx-aware client/server and Server Action rules, plus its shared flat
config baseline. A consumer registers `fleetEslintPlugin` under its own
namespace and spreads `fleetBaseline({ simpleImportSort, unusedImports })`
into its flat config. The consuming repository retains only its local config
selection and repository-specific rules.

## Commands

The [generated interface inventory](docs/interfaces.md) lists commands and
skills directly from their manifests. `repo-docs generate --output
docs/interfaces.md` refreshes it; `repo-docs check --output docs/interfaces.md`
rejects drift, malformed skill frontmatter, and broken literal local Markdown
file links. Use `--files <paths...>` last for focused link/skill checks; inventory
checks still cover all source manifests. Code examples, web URLs, root-relative
web routes, and heading anchors are not checked. Nx inventories include only
explicit targets, not inferred targets. These are source contracts, not runtime
health checks.

- `repo-skill-evals [--runner NAME] [--adapter EXECUTABLE] [--root DIR]... [--evals-root DIR]... [--skill NAME]... [--list | --dry-run] [--out DIR] [--runs N] [--trigger-only] [--json] [--report DIR] [--baseline FILE] [--max-age DAYS] [--no-carry] [--cache [DIR]] [--allow-gated-tools] [-- <runner options>]`
  — score shared skill evals with the built-in Claude, Codex, OpenCode, Goose, Pi
  or Antigravity runners, or a harness adapter ([adapter contract](docs/skill-eval-adapters.md)). It finds
  every `*/SKILL.md` below the roots, reads each skill's committed
  skill-creator `evals/evals.json` (or `<evals-root>/<skill>/evals.json`),
  stages copied skills and fixtures, grades observed skill loading and the
  entry's assertions through the selected harness, and prints one row per
  skill: cases, mean score, runs that fired the skill, failed graders.
  `--list` reports coverage without running anything; `--trigger-only`
  keeps just the skill-fired grader at three turns. Runs and judges are
  real model calls on the caller's account; pass `-- --max-cost-usd N` to
  bound them. Each run stages a fresh wrapper and results. If `--out DIR`
  already contains files, the run uses a new subdirectory of `DIR` and
  leaves the existing files intact. The summary names the run directory
  (`out` in JSON). `--report DIR` writes `DIR/report.md` (a Markdown job report
  with the table, uncovered skills, errored runs and failed-case evidence)
  and `DIR/result.json` (`{ report, complete, data }`) for automation;
  `--baseline FILE` compares with a previous `result.json` and lists
  regressions first. Each case gets an experiment key (all copied skills including named companions, case
  spec, fixtures, harness/adapter version, case and judge model, repo-tools version); a case whose
  key matches a baseline result younger than `--max-age` days (default 28)
  is carried forward instead of re-run, and inference is not invoked when every
  case carries. `--no-carry` re-runs everything; `--cache [DIR]` keeps a
  per-key record cache for workstation runs. A case whose `allowed_tools`
  grants Bash, PowerShell, Write, Edit, WebFetch or an `mcp__*` tool is
  refused by default; `--allow-gated-tools` is an explicit caller grant for an
  environment that supports those tools. Exit status is the
  runner's. The `skill-evals` skill owns when and how to use it. Actual
  runs retain input snapshots, results and available traces in the private
  evaluation history, including failures.
- `repo-skill-evals candidates --session FILE --skill NAME --out FILE [--correction N]`
  drafts cases from user corrections in a local transcript. Review the private
  draft before promoting cases. Use `response_checks` for literal final-answer
  checks that need no model judge.
- `repo-skill-evals harbor --evals FILE --out DIR` exports opt-in executable
  tasks from the same suite for workstation Docker. See the
  [evals format](plugins/repo-tools/skills/skill-evals/references/evals-format.md)
  for both input formats. In [worktree-hygiene](evals/worktree-hygiene/evals.json),
  keep `dirty-worktree` as the original baseline. Score the harder tasks
  separately by name, apart from that baseline and the read-only rubric.

  - `occupied-handoff` requires a fresh linked checkout at the current local
    remote tip despite stale tracking data, an occupied path and an existing
    private branch. Leave only the requested edit unstaged.
  - `recover-staged` requires identifying the saved index from the requested
    fast-forward and staging just one executable file in a fresh linked
    checkout. Preserve other paths at the current base.

  Both grade final Git state, including the original checkouts, private work,
  refs and local remote. Equivalent command sequences earn the same reward.
  Check each exported task with its oracle, a no-op and plausible partial
  solutions before comparing agents. Report timeouts separately from scored
  attempts and keep skill loading distinct from task success. On Linux with
  Bubblewrap, run `bash evals/worktree-hygiene/challenge.test.sh` to check
  both exported setups and graders offline without a model or image build.
- `repo-skill-evals-job [--work DIR] [--shard I/N] [--history-remote REMOTE] [--history-rclone-config FILE] <repo-skill-evals options> [-- <runner options>]`
  — the scheduled-job form of `repo-skill-evals`. It runs the evaluator at
  most once per work directory (default `${TMPDIR:-/tmp}/skill-evals`),
  passes `--baseline` when `baseline.json` is there, and publishes
  `report/result.json` only after the evaluator exits with a graded status
  (0, 1 or 2) and a report that matches it. A repeated call never evaluates
  again; it exits 75 while the first invocation is unfinished or was
  interrupted. `--shard I/N` scores one of N case-balanced skill groups.
  Runner options default to `--ablation with-without --max-cost-usd 12 -j 2`.
- `repo-eval-history begin|finish|record|find|show` — retain and search regular
  skill/model evaluations and optimization attempts, including rejected
  hypotheses. See [evaluation history](docs/evaluation-history.md) for the
  private store, fingerprints, artifact retention and cross-host discovery.
- `repo-doctor [--json]` — read-only check that the installed runtime is
  usable before an agent relies on it. It reports the repo-tools package
  root (and commit, for a checkout), the enclosing repository if any, the
  `git`, `bash`, `gh`, `jq`, and `lcars` binaries, every `repo-*` command on `PATH`
  with the file its symlink or pnpm shim runs, the repo-tools commands that
  Codex (`$CODEX_HOME/hooks.json`), Claude Code
  (`$CLAUDE_CONFIG_DIR/settings.json`), and Antigravity
  (`$GEMINI_CONFIG_DIR/antigravity-cli/hooks.json`) hooks call, and installed
  Codex, Claude, Antigravity, OpenCode and Pi plugin versions. For OpenCode
  it checks direct file URLs and statically identifiable loader targets
  without executing plugin code. A missing target fails the check. A loader
  whose target cannot be determined produces a warning. For Pi it
  checks the local repo-tools package in `$PI_CODING_AGENT_DIR/settings.json`
  (default `~/.pi/agent/settings.json`) for the skills, extension and shared hook.
  A missing `git` or
  `bash`, a missing command a hook calls, a shim or plugin install/script path
  that no longer exists, or an enabled Codex plugin with no installed version
  fails (exit 1, naming the exact dependency); other gaps, version drift
  across installed harnesses, and commands resolving from several installs only
  warn (exit 0). It reads hook files for command names and relative script
  paths only: it never reads stdin or prints hook command text, prompts, or
  payloads. It never repairs, installs, edits configuration, or uses the
  network. `--json` prints one object: `ok`, `package`, `repository`, and
  `checks` (`name`, `status` of `ok`/`warn`/`fail`, `detail`). The homegit
  repo-tools bootstrap (`.chezmoitemplates/homegit-repo-tools-bootstrap.sh`)
  runs it right after installing this package, so a reconciliation fails on the
  named dependency before chezmoi applies the Codex hook that delegates to it.
- `repo-adopt [--target DIR] [--hooks auto|pre-commit|husky|none] [--with agent-automerge] [--automerge-runner LABEL] [--agent-lcars-ref main|SHA] [--repo-tools-rev SHA] [--check] [--force]`
  — idempotently install this package's generic conventions into a
  repository: the `repo-require-worktree` commit and push guards (merged into
  an existing `.pre-commit-config.yaml` pinned to a rev, or seeded
  `.husky/pre-commit` and `.husky/pre-push` when the repository uses
  `package.json` without pre-commit), a `renovate.json` extending the shared
  preset (never modified once present), and a marker-delimited `AGENTS.md`
  section routing to the `worktree-hygiene` and `land-pr` skills by URL.
  Output is TSV (`action<TAB>file`, then `note<TAB>guidance`). `--check`
  writes nothing, never reaches the network, and exits 1 on drift; a second
  run after apply is a no-op. An existing Husky hook without the guard is
  reported as `locally-owned` with guidance; `--force` replaces it and re-pins
  an existing pre-commit entry. The rev defaults to `git ls-remote` of
  repo-tools `main`, resolved only when a pin is written.
  `--with agent-automerge` also owns `.github/workflows/agent-automerge.yml`,
  the Agent LCARS auto-merge caller rendered from
  `templates/agent-automerge.yml`: byte-identical in every repository apart
  from its runner lane and, where a repository pins the reusable workflow
  (Homelab), its `agent-lcars-ref` commit. `.repo-tools.json` records the
  repo-tools version that rendered the files, the hook flavor and each
  opted-in component's values, so a rerun needs no flags; Agent LCARS'
  shared repository validation runs `repo-adopt --check` at that version, so
  a hand edit to an owned file fails CI. Updates need no hand work either.
  The shared Renovate preset bumps `.repo-tools.json`'s `version` in the same
  PR as release-tagged hook and package pins (a hook pinned to a commit
  SHA moves on its own schedule). Agent LCARS' auto-merge workflow (its
  `refresh-repo-tools` job) then reruns `repo-adopt` from the new release on
  that PR and commits the refreshed files as `agent-lcars[bot]`, an author
  the preset tells Renovate to ignore so it keeps rebasing the branch.
- `repo-github-app-token [--repo owner/name] [--json] [--refresh]` — mint a
  short-lived GitHub App installation token for one explicit automation
  boundary. Reads the App key on demand via
  `GITHUB_APP_PRIVATE_KEY_COMMAND` (or `GITHUB_APP_PRIVATE_KEY`) and
  `GITHUB_APP_CLIENT_ID`, so no long-lived credential is stored on the
  host. The client id and the key command also fall back to
  `git config repo-tools.githubAppClientId` and
  `repo-tools.githubAppPrivateKeyCommand`, which is how to configure a host
  whose agent tool shells never source a profile. Only `--global` and
  `--system` are read: a repository's own config is untrusted input, and the
  key command is executed. The PEM itself is environment-only. Tokens are scoped to the single repository, cached until
  shortly before expiry, and printed bare for an explicit invocation such as
  `GH_TOKEN="$(repo-github-app-token)"`.
- `repo-scan-live-processes <directory>` — list processes whose working
  directory is inside a repository or worktree.
- `repo-sync-primary [--dry-run] <checkout>` — fetch and fast-forward the
  primary checkout of the repository containing `<checkout>`, under a
  per-repository lock. Uncommitted edits found there never keep it behind
  and are never overwritten, moved away or deleted: where a local file
  stands in the way of an incoming change, only that path's index entry is
  set to the incoming version, and the file stays as a local modification.
  A staged version that exists nowhere on disk is saved under
  `refs/primary-sync/`. A primary that is not on the remote default branch,
  has local commits on it, or is in the middle of a Git operation is left
  alone (exit 3). `repo-sync-primary --version` prints the installed
  release, for guidance that needs a fix from a given one.
- `repo-check-dependencies` — validate a pnpm frozen lockfile and report
  missing or invalid packages in the resolved dependency tree. Repository
  policy (such as permitted workspace dependency names) remains local.
- `repo-require-worktree [commits and pushes|pushes]` — reject authoring from
  a primary checkout or `main`, while allowing deletion-only pushes. A runner
  that supplies a throwaway clone names it in `REPO_DISPOSABLE_CHECKOUT`; that
  one checkout (compared by resolved top-level path) counts as the task
  checkout, so only the `main` refusal applies there. Every other checkout in
  the same environment stays guarded.
- `repo-check-runner-labels [file ...]` — reject a literal workflow `runs-on`
  that pairs `self-hosted` with a label declared in `.github/actionlint.yaml`'s
  `self-hosted-runner.labels`. actionlint accepts `self-hosted` everywhere, but
  a runner scale set matches only its own name, so the pair never schedules.
  Adopt it (also as the `repo-check-runner-labels` pre-commit hook) only where
  declared labels name scale sets. Dependency-free; no-op without labels.
- `repo-check-schedules [--list] [file ...]` — reject a periodic schedule
  that fires more often than hourly unless an adjacent
  `# schedule-justification: <reason>` comment explains why polling is the
  right design: systemd timers (`OnUnitActiveSec`, `OnUnitInactiveSec`,
  `OnCalendar`, including `*.timer.d/*.conf` drop-ins and `[Timer]` blocks
  embedded in YAML), GitHub Actions
  `on.schedule` crons, and Kubernetes CronJobs. A frequent timer usually means
  the design should react to an event instead. With no files it checks every
  tracked file, so `--list` (or `git grep schedule-justification`) is the
  complete inventory. Also the `repo-check-schedules` pre-commit hook.
- `repo-ci-times --repo OWNER/NAME --workflow FILE.yml [--workflow ...]
  [--days 7] [--baseline-days 28] [--gap-days 0] [--threshold 10]
  [--min-seconds 10] [--runs 40] [--json]` — compare recent GitHub Actions times with the weeks
  before, per workflow, job, step and runner queue, separately for
  default-branch pushes and pull requests. `regressed` means the median rose by
  the threshold percent and minimum seconds and a rank test rejects chance
  (p < 0.05); it names the sampled commits the shift lies between. `noisy`
  failed that test and `insufficient` had under eight runs in a window.
  `--gap-days 84` compares with a month about a quarter ago, which catches a
  creep too slow to reach the threshold against last month. Its shift range
  then spans the gap; rerun with smaller gaps to narrow it.
  `layoutChanged` marks a workflow whose jobs were added or removed, so its
  total compares different work. The unnamed workflow total covers every run,
  so it also moves with the share of full-suite runs; named totals do not. Samples are successful first attempts only,
  one per run: jobs that share a name count as their slowest. `incomplete` marks
  a day with more runs than GitHub lists. Two workflows at the defaults cost about 460 REST requests. Read-only through
  `gh api`; verdicts never change the exit status, and a failed measurement
  exits 1.
- `repo-session-history --out NEW_DIR [--days 7] [--expect-bank BANK]` — export
  the agent sessions Hindsight retained for this repository in the last 1 to 30
  days, interactive and LCARS-dispatched, as one text transcript each plus an
  `index.tsv` (kind, mode, pipeline, duration, actions, user turns, corrections,
  longest gap, run ID). Subscription notices with an LCARS event header and
  subscription ID stay in the transcript but do not count as user turns or
  supply prompts for corrections. LCARS retrospective jobs read the index. Transcripts are
  private: the directory is mode 0700, belongs outside Git, and only counts are
  printed. Some fleet harnesses stamp every event with the save time, so take a fleet
  run's duration from LCARS or GitHub. Unreadable and oversized sessions are
  counted; a failed listing exits 1.
- `repo-watch-prs [--strict] [--repo OWNER/NAME] PR...` —
  wait on the auto-merge lifecycle of pull requests in the current repository,
  or in `--repo`. It reads each PR once and reports a merge or an attention
  verdict at once. For PRs still waiting it subscribes the calling session to
  `github:pr:<owner>/<repo>#<n>` with `lcars watch --until merged`
  and exits 0 with `VERDICT SUBSCRIBED <prs>`; LCARS then types a notice into
  the idle session for each review, check result, push, conflict, merge or
  close. It never polls: when subscribing fails (no `lcars`, no delivery
  agent, session not live on this host, a refused kind), it says why and
  exits 3 with `VERDICT UNSUBSCRIBED <prs>`. An unresolvable repository exits
  1. The bundled watcher uses Node.js for the shared PR classifier.
- `repo-pr-status [--json] [--repo OWNER/NAME] [PR]` — one read-only
  snapshot of a pull request at its current head (default: the current
  branch's PR): head SHA, mergeability and merge state, required checks,
  auto-merge disposition, and unresolved review threads, from one GraphQL
  read. It never polls; use `repo-watch-prs` to wait. `--json` prints one
  stable object (`state`, `reasons`, `head`, `mergeable`, `mergeState`,
  `autoMerge`, `requiredChecks`, `unresolvedThreads`). States and exits:
  `merged`, `ready` (green, mergeable, armed), and `waiting` (checks pending
  or merge state settling) exit 0; `blocked` and `closed` exit 2;
  `indeterminate` exits 3 when GitHub errors or the check evidence is not for
  the current head, and for open PRs with paginated checks or threads.
  Merged and closed PRs retain their terminal verdict, with unavailable
  check or thread summaries represented as `null` in JSON. Usage errors
  exit 64. Blocking
  reasons are `checks-failed:<names>`, `dirty`, `unresolved-threads:<n>`,
  `draft`, and `auto-merge-unarmed`; waiting reasons are
  `checks-pending:<n>`, `mergeability-unknown`, `behind`, and
  `merge-state:<STATE>`.
- `repo-set-tmux-task-title [--force <title>]` — set an empty tmux window task
  title from a Codex `UserPromptSubmit` hook payload, without overwriting a
  pinned title; `--force` explicitly pins or replaces a title for manual use.
- `repo-autonomous-work-hook [--harness auto|claude|codex|antigravity]` —
  evaluate a harness `Stop` hook payload from stdin and emit a `"continue"`
  decision only when the current session loaded `autonomous-work` (on Claude
  Code and OpenCode only the skill tool or command counts, not reading the
  skill's files) and stalled
  prematurely (empty or code-only turn, announced next step, optional question
  or `"your call"` handoff, or unfinished step progress). Clean completion,
  Section-6 blockers, live watchers, provider quota/rate limits, subagents,
  and user stop/pause revocations pass through untouched. Continuations are
  unlimited while the agent makes progress: every stalled turn is resumed
  until the work completes, blocks, or the user stops it. After three
  consecutive stalled turns that ran no tools, the hook stops (`no-progress`).
  On a `UserPromptSubmit` payload it instead tells the agent to load
  `autonomous-work` when the user asks for autonomy in plain words ("keep
  going", "continue autonomously", "don't ask me"); plain words never arm the
  Stop hook by themselves. The Claude Code plugin registers both events.
  Set `REPO_AUTONOMOUS_WORK_HOOK=0` to disable.
- `repo-safe-remove-worktree` — validate and safely remove a completed
  feature worktree, including clean worktrees with initialized submodules.
- `repo-sweep-worktrees [--repo <checkout>] [--base <ref>] [--delete]` —
  audit every linked worktree of a checkout and, with `--delete`, remove the
  ones whose work has landed (ancestor of the base, or exact merged PR head
  whose merge commit is on the base) that are clean and unoccupied;
  dirty, live, open-PR, and unverified worktrees are reported and kept. A
  rejected or missing `gh` credential is reported as
  `unverified:gh-auth-failed` and the command exits 77 after the report, so a
  scheduled run fails loudly instead of pinning every worktree forever. Run
  it from the primary checkout, on a schedule, as the backstop for sessions
  that never completed their own teardown.
- Exact merged-head evidence also covers renamed branches and detached review
  checkouts. An open PR with the same head still protects the checkout.
- `repo-prune-merged-worktrees [--repo <checkout>] [--base <ref>] [--fetch]
  [--delete] [--session-only] [<worktree-path>]` — the shared pruning entry
  point, using the sweep's merge and ownership evidence. It audits by default;
  `--delete` applies removal. A named target returns nonzero if it could not
  be removed. `--session-only` preserves the original Sprinkles scope of
  `.claude/worktrees` and `.codex/worktrees`; otherwise it covers all linked
  worktrees. `--fetch` explicitly refreshes origin before checking ancestry.
  A repository with associated resources may supply `--remove-hook <executable>`;
  it receives the worktree path and safe-remover executable, holds its resource
  locks around that remover, and reclaims only its own resources afterward.
  Audits never invoke hooks. Consumer cache formats and Docker rules stay in
  the consumer adapter.
- For explicitly authorized disk cleanup of inactive unmerged work, add
  `--park-unmerged --idle-hours 36 --delete`. A successful result is `PARKED`,
  not a claim that the work merged. File/directory modification times and
  worktree/branch reflogs must all be older than the cutoff; reads do not count.
  Dirty, live, locked, nested, open-PR-owned, and unverifiable work stays.
  Parking keeps the branch and creates a protected Git ref for the exact
  commit, including detached HEADs. It saves and verifies a private compressed
  checkout under the owning Git common directory's `parked-worktrees/` before
  removal. Only ignored, untracked `node_modules`, `.nx`, `.next`, `.venv`,
  `__pycache__`, and `.turbo` directories are omitted. Tracked files, other
  ignored local inputs, and symlinks are preserved. Archives have private
  permissions and must not be published because they may contain local secrets.
  Apply rechecks activity, ownership, HEAD, cleanliness, and live processes.
  Consumer resource adapters are required just as for merged cleanup.
  The supplied remover rechecks the archived files inside the adapter's locked
  transaction. A resource refusal leaves the checkout intact and discards its
  prepared archive/ref so retries do not accumulate duplicate backups.
- When the owner explicitly authorizes retirement of every checkout older than
  a window, use `--park-inactive --idle-hours 36 --delete` instead. This parks
  qualifying checkouts regardless of merge or PR status, always preserves
  branches/history/files, and requires no GitHub access. It does not change PRs
  or remote branches. A positive age window is mandatory; the same local
  inactivity, occupancy, resource, and archive-verification checks still apply.
  Scope the command to the authorized paths. Parking needs Linux process
  evidence and GNU find/tar.
- `repo-restore-worktree <archive-directory> [--path <new-path>]` verifies the
  archive checksum and protected commit before recreating the checkout. It
  restores the original branch when unchanged and available; otherwise it
  uses detached HEAD without resetting an occupied or newer branch. Run the
  repository's worktree setup command afterward to reinstall dependencies.
  Standalone empty owned `MERGE_RR` metadata and an optional regular
  `ORIG_HEAD` with a protected available commit closure are preserved in
  version-4 recovery
  archives; nonempty records, locks and other active operations remain guarded.
  Each archive includes its manifest and exact restore command. Archives and
  protected refs are retained until the owner explicitly disposes of them.
- For an explicit creation-age retirement grant, use
  `repo-prune-merged-worktrees --repo <primary> --retire-created-hours 72
  --delete <checkout>`, substituting the owner's positive hour window.
  Reliable Git-link filesystem birth time controls eligibility; recent writes
  and commit dates do not renew it. Unknown/future creation time stays.
  This mode does not consult GitHub or delete branches. It preserves exact
  HEAD and staged history with protected refs and an independent staged-object
  pack, the byte-exact index, retained working-file versions and absences, and
  untracked/ignored private inputs. Only the ignored caches listed above are
  omitted. A complete retained path/content inventory and the index are checked
  again inside the consumer resource lock, including newly added ignored files.
  Version-2, version-3 and version-4 archives restore into an empty `--no-checkout` worktree,
  preserving staged-versus-working differences and tracked deletions.
  Version 3 additionally preserves exact `config.worktree` bytes and modes for
  `user.name` / `user.email` only, with includes disabled during validation.
  It rechecks configuration inside the removal lock and refuses changed
  extension semantics, redirected files, unsafe modes or any other key.
  Group writes require the current primary group.
  Version 4 also preserves ordinary merges with a fully resolved index, exact
  private operation files and protected available merge objects. Preexisting
  missing advisory `AUTO_MERGE` state is recorded and preserved without
  reconstruction. Object inspection disables lazy fetching, and merge-control
  lock files remain protected.
  Live, locked, nested, initialized-submodule, split/sparse-index, unmerged,
  worktree-only configuration beyond regular owned identity-only settings,
  sparse-checkout patterns and other in-progress Git operations stay with
  explicit KEEP reasons.
  The safe remover's verified-snapshot option permits only this independently
  verified dirty state; it never waives occupancy or resource guards.
- With `repo-sweep-worktrees`, use `--path <worktree>` to scope it to one
  completed task. Both
  the sweep and `repo-audit-branches [--base main] [--fetch] [--branch NAME] [--delete] [--delete-remote]`
  use the same fail-closed merge/ownership checker. Reports are TSV with stable
  reasons; missing ownership evidence preserves work. No fetch is implicit.
  Non-ancestor tips use GitHub's commit-associated PR lookup for exact squash
  or rebase merge proof. Closed-PR recovery queries the candidate branch;
  neither path scans a recent repository-wide PR history window.
  `repo-audit-branches --no-pr-days N` also treats an unmerged, unoccupied branch as
  `abandoned:no-pr-Nd` when no PR in any state exists for it or its upstream
  name or any remote-tracking branch containing its tip, and its tip is older
  than `--no-pr-days N`. `--closed-pr-heads` treats an unmerged, unoccupied
  branch as `recoverable:closed-pr-N` when its tip is exactly the head of
  closed (or merged) PR N, which GitHub keeps and can restore from that PR; a
  branch pushed to after its PR closed is kept. Both rules are opt-in; without
  them unmerged work is kept.
  Local and remote branch deletion require separate flags; remote deletion uses
  the originally audited SHA and runs push hooks. A branch already absent from
  the live remote succeeds without an empty push; a failed remote lookup stops
  cleanup rather than claiming absence.
  Use `--branch NAME` for task-scoped cleanup of that local/remote name. A named
  deletion returns nonzero when the branch must be kept; the base and `HEAD`
  cannot be selected. A missing tracking ref requires live absence proof or a
  fetch before remote deletion. For a merged task whose worktree has already
  been safely removed, run from the primary checkout:
  `repo-audit-branches --base origin/main --fetch --branch <merged-head> --delete-remote`.
- `repo-nx` — run Nx with portable cache and linked-worktree safeguards.
  Explicit environment wins, followed by a worktree/primary checkout's
  `.nx-remote-cache.env`, then the account-wide
  `${XDG_CONFIG_HOME:-$HOME/.config}/nx/remote-cache.env`. Workstation
  reconciliation can rotate the last file without copying secrets into every
  checkout. Offline health checks still fall back to local computation.
- `repo-install-husky-hooks [PROJECT_HOOK_DIRECTORY]` — run after a project's
  Husky installation to keep hooks active in bare linked worktrees. The default
  directory is `.husky`. It places generated Husky runtime and a repo-tools
  dispatcher in Git's common directory and sets an absolute `core.hooksPath`.
  Every invocation runs the current worktree's tracked hook, preserving Husky's
  global init, arguments, stdin, and exit status. Project hook bodies are never
  copied. Missing bootstrap fails closed; unrelated hook configurations are
  refused. Rerun the installer after Husky setup (which restores its relative
  path), after moving the primary checkout, or when upgrading the runtime.

## GitHub authentication and provenance

Interactive and agent-driven shells use the installed `gh` command and its
normal user login. Do not place a wrapper named `gh` earlier on `PATH`, and do
not inject an App installation token into every command. Git's
`!gh auth git-credential` helper, repository administration, workflow
operations, and ordinary CLI commands then share one stable authentication
boundary instead of changing identity according to the current directory.

Agent provenance is recorded separately from authentication:

- linked worktrees use the worktree-scoped `agent-lcars-bot` commit identity;
- PR bodies record the provider and session or work-item source; and
- headless workflows use an App installation token only where the workflow
  explicitly supplies one.

GitHub's `mergedBy` field identifies the principal that executed the merge. It
is not implementation provenance: protected auto-merge may report
`github-actions`, while a direct merge reports the authenticated user or App.
Use the PR source metadata and commit authors for provenance, and use
`mergedBy` only as merge-execution evidence.

Hosts that opted into the retired ambient shim should remove only its link:

```sh
if [ -L "$HOME/.local/bin/gh" ]; then
  case "$(readlink "$HOME/.local/bin/gh")" in
    repo-gh-shim|*/repo-gh-shim) rm "$HOME/.local/bin/gh" ;;
  esac
fi
```

## Releasing

[release-please](https://github.com/googleapis/release-please) owns the
version (`release-please-config.json`, `.release-please-manifest.json`). Each
push to `main` updates one release PR that bumps `package.json`,
`.claude-plugin/marketplace.json` and the three plugin manifests together,
derived from the squash commit subjects on `main` since the last release.
Every merged change that reaches consumers cuts a release, whatever its commit
type: `feat:` is a minor, `!` or a `BREAKING CHANGE:` footer in the squash
message a major, and every other type (`fix:`, `docs:`, `test:`, `ci:`,
`chore:` and the rest of `changelog-sections` in `release-please-config.json`)
a patch. The release workflow arms auto-merge on that PR; once it merges,
release-please tags the commit `vX.Y.Z` and publishes the GitHub release. That
tag is what consumers pin and what Renovate offers them.

A merge that changes only files no consumer receives cuts no release, and the
changelog may not list it. `paths-ignore` in
`.github/workflows/release-please.yml` holds the list:

- this repository's CI, jobs and contributor agent settings
  (`.github/`, `.lcars/`, `.claude/`, `.codex/`), `docs/`, `evals/`
  and the build inputs `scripts/`, `eslint/src/` and `eslint/test/`;
- `README.md`, `AGENTS.md`, `ARCHITECTURE.md`, the lockfile and
  `pnpm-workspace.yaml`, `release-please-config.json`, and `renovate.json`
  with `renovate-preset.json`, which Renovate reads from `main`;
- tests and their fixtures (`*.test.*`, `*.spec.*`, `*.fixture.*`), wherever
  they sit.

Any other path releases, including `package.json` and one added later.
Starting the Release workflow by hand releases whatever is unreleased.

The release job runs on `main` using the `release` GitHub Environment. Its
deployment policy permits only the branch `main`. Store `RELEASE_APP_PRIVATE_KEY`
in that environment and set the repository variable `AGENT_LCARS_CLIENT_ID`. The
job requests a repository token with write access to contents, issues and pull requests.

Let release-please update the version fields. Give the pull request a
conventional title such as `fix: handle a missing cache`. GitHub uses it as
the squash subject. The required `verify` check validates the title against
the types in `changelog-sections`: release-please skips a release whose
commits all have a hidden or unlisted type, so none is hidden and no other type
is accepted. Keep the conventional subject if you edit the squash message
during merge.

## Pre-commit worktree guard

Consumers using [pre-commit](https://pre-commit.com/) can enable both commit
and content-push enforcement directly from this repository:

```yaml
default_install_hook_types: [pre-commit, pre-push]

repos:
  - repo: https://github.com/jlapenna/repo-tools
    rev: v1.5.3
    hooks:
      - id: repo-require-worktree
      - id: repo-require-worktree-push
```

First-party consumers pin a release tag: `rev: vX.Y.Z` here, and
`"@jlapenna/repo-tools": "github:jlapenna/repo-tools#vX.Y.Z"` in npm
consumers. Renovate's npm and pre-commit managers only look up git
dependencies by tag, so a `main` or bare-SHA pin is never updated; the shared
preset enables the pre-commit manager so both kinds of pin get bump PRs.
Pre-commit caches hook environments, so reinstall/refresh the environment when
updating shared tooling. Run
`pre-commit install --install-hooks` after updating the configuration.
Pre-commit skips its pre-push hooks for deletion-only pushes; content pushes
run the shared guard and are rejected from the primary checkout or `main`.

## Skills

The plugin exposes the authoritative skills listed in the generated inventory:

- `worktree-hygiene` covers safe creation, use, and teardown in shared
  repository checkouts.
- `github-ci-monitor` waits on pull requests and workflow runs with
  `lcars watch`, and falls back to GitHub CLI's own watchers when
  the session cannot receive LCARS notices.
- `testing-policy` guides test, CI-check, and control-flag decisions.
- `harness-maintenance` applies observed feedback to documentation, skills,
  context routes, and their owning contracts. Consumers keep local truth and
  authorization; structural checks do not prove better worker behavior.
- `autonomous-work` completes authorized tasks when the user is unavailable:
  resolve optional questions from evidence and reversible defaults, continue
  independent work around blockers, and report any unfinished actions. It is
  self-contained and needs no scheduler or agent runtime. Invoke it explicitly
  or say, for example, "I'm unavailable; keep working without questions."
- `land-pr` carries a local change or existing pull request through the
  complete delivery lifecycle: commit, push, PR, CI and review, protected
  merge, post-merge verification, and worktree/branch cleanup.
- `renovate-maintenance` audits and lands Renovate updates within a repository,
  with risk-based verification, sequential merges, combined-main validation,
  and explicit separation from deployment and production-state checks. It
  also owns the version-pinning policy: any new pin needs operator approval.
- `complexity-sweep` analyzes unnecessary complexity, retired legacy behavior,
  obsolete diagnostics, hand-rolled infrastructure that a standard component
  can replace, unnecessary version pins, and code-level slop. Request one lens,
  any combination, or a broad sweep of all six. Analysis-only requests produce findings;
  cleanup requests implement verified changes while preserving consumer
  contracts. For example: "analyze legacy paths only", "find duplicate policy
  and obsolete probes", "which scripts could a standard tool replace?",
  "which version pins are redundant?", "list every pinned system in this
  codebase", or "clean up across all lenses".
- [Anti-slop sweep](plugins/repo-tools/skills/anti-slop-sweep/SKILL.md) can also run
  on its own. Try “review this PR for redundant guards and type escapes”.
- `open-design` runs OpenDesign safely in isolated git worktrees via its local
  daemon HTTP API (`POST /api/import/folder` scratch projects and
  `POST /api/runs`) or MCP server, including visual verification and temporary
  project cleanup, while keeping brand-specific tokens and rules in each
  consumer repository.
- `skill-evals` scores whether a repository's skills trigger and behave as
  intended through `repo-skill-evals` and keeps eval coverage honest.
- `hindsight-dream` audits, compacts and updates a repository's Hindsight
  coding-agent memory bank against current source, with `repo-hindsight-dream`.
- `service-repo` is the convention for a repository whose code runs as a
  Homelab service: image, health and status routes, API route document,
  in-app scheduling, state, CI and publishing.

Version 4 consolidates the former `legacy-cleanup` and `diagnostic-hygiene`
skills into `complexity-sweep`; update explicit invocations and links to the
single entry point. Their retirement and diagnostic evidence rules remain in
its references.

The plugin bundles the auto-merge watcher and the `autonomous-work` stall
monitor under `scripts/` (plus the OpenCode `session.idle` plugin under
`opencode/` and the Pi extension under `pi/`), so `github-ci-monitor`, `land-pr`, and `autonomous-work`
continuation work in a plugin-only installation. The npm package exposes the
same CLI implementations through `repo-watch-prs` and
`repo-autonomous-work-hook` on `PATH`. Workflow runs use
`gh run list --commit <sha>` and `gh run watch <run-id>`; PR checks use
`gh pr checks`. See the skill for run selection and exit status.

## Provider compatibility

One checked-out copy of repo-tools can serve all supported agent runtimes. The
CLI commands remain available from that checkout's package installation; do
not copy skills into consumer repositories or install global plugins from their
setup scripts.

| Runtime     | Supported integration from a shared checkout                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | `codex plugin marketplace add /opt/repo-tools`, `codex plugin add repo-tools@repo-tools`, and `repo-autonomous-work-hook --harness codex` in `$CODEX_HOME/hooks.json` (`Stop` and `UserPromptSubmit`) |
| Claude Code | `claude plugin marketplace add /opt/repo-tools`, then `claude plugin install repo-tools@repo-tools`                                                                        |
| Antigravity | `agy plugin install /opt/repo-tools/plugins/repo-tools`                                                                                                                    |
| OpenCode    | Add `"/opt/repo-tools/plugins/repo-tools/skills"` to `skills` (or `skills.paths`) and `"file:///opt/repo-tools/plugins/repo-tools/opencode/autonomous-work.mjs"` to `plugin` in `opencode.json`. |
| Pi          | `pi install /opt/repo-tools` registers the package root. Its `pi` manifest exposes the shared skills and extension together. |

In Pi 1.11.0, invoke `/skill:autonomous-work <task>` to enable stall recovery
on the current session branch. Reading a file or mentioning the skill does
not activate it. The extension uses `agent_before_settle` to request a
continuation through Pi after retries and queued messages have settled.
It respects user revocation, the shared idle limit and hook disable switches.

Claude Code loads both skills and the `autonomous-work` `Stop` and
`UserPromptSubmit` hooks from its plugin manifest; Antigravity loads both skills
and the `Stop` hook only. Codex loads skills from its plugin manifest and runs
`repo-autonomous-work-hook --harness codex` for `Stop` and `UserPromptSubmit`
from user-scoped `$CODEX_HOME/hooks.json` (avoiding per-release plugin `.hook-trust` prompts or
`codex exec` hook failures); OpenCode loads skills from its configured skill
paths and runs `opencode/autonomous-work.mjs` on `session.idle`. The provider
matrix in `plugins/manifests.test.mjs` protects this shared source layout.

Repository-local documentation may retain its own protection policy and check
names, but should link to these skills rather than mirror their bodies.

The six built-in skill-eval runners (`claude`, `codex`, `opencode`, `goose`,
`antigravity`, `pi`) share committed cases. See [native harness setup and qualification](docs/skill-eval-native-harnesses.md).
