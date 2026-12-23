# Architecture

repo-tools packages repository-safe commands, reusable workflow skills, and a
shared ESLint implementation. It is infrastructure consumed by agents and
repositories, but it does not own an agent runtime.

## Delivery Flow

```text
source modules
  |-- bin/ command implementations
  |-- plugins/repo-tools/skills/ workflow guidance
  |-- plugins/repo-tools/scripts/, opencode/ & pi/ portable plugin hooks
  |-- eslint/ shared lint rules
  v
package + Codex/Claude/Antigravity/OpenCode/Pi plugin surfaces
  v
consumer repositories and agent runtimes
```

Consumers install or reference these interfaces. They retain their own
repository policy, check names, deployment rules, and product behavior.

## Ownership Map

| Concern | Source of truth | Evidence |
| --- | --- | --- |
| CLI behavior | implementation in `bin/`, or in `plugins/repo-tools/scripts/` for commands the plugin also bundles (`package.json` `bin` maps each command) | `*.test.*` scripts in `bin/` |
| Safe worktree lifecycle | `worktree-hygiene` skill, removal commands and `repo-sync-primary` | worktree, process and `bin/sync-primary.test.sh` tests |
| CI monitoring | `lcars watch`, GitHub CLI, auto-merge watcher, and `github-ci-monitor` skill | auto-merge watcher tests and exact-run consumer verification |
| PR delivery workflow | `land-pr` skill | skill validation and real protected consumers |
| Testing policy | `testing-policy` skill and reference | documented examples |
| Service repository convention | `service-repo` skill | consumer service repositories and `jlapenna/service-template` validation |
| Harness context and skill maintenance | `harness-maintenance` skill | native documentation checks and outcome evidence from consumers |
| Autonomous execution within granted scope | `autonomous-work` skill, `repo-autonomous-work-hook`, `opencode/autonomous-work.mjs` and `pi/autonomous-work.mjs` | `bin/autonomous-work-hook.test.mjs`, task-native verification, and observed agent use |
| Complexity, legacy, diagnostic and standard-component sweeps | `complexity-sweep` skill with optional lens references | current-source findings, consumer retirement and live-route evidence, preserved contracts and maintenance reduction |
| Hindsight memory dreaming and bank curation | `hindsight-dream` skill, `repo-hindsight-dream`, and `plugins/repo-tools/scripts/repo-hindsight-dream.mjs` | `bin/hindsight-dream.test.mjs` and bank reconciliation evidence |
| OpenDesign worktree isolation and daemon/MCP workflow | `open-design` skill | manifest validation, `evals/open-design/evals.json`, and consumer design-system runs |
| Skill eval coverage and scoring | `skill-evals` skill and `repo-skill-evals`; this repository's own evals in `evals/<skill>/`, outside the published plugin | wrapper and case generation tests, runner results per skill |
| Durable evaluation provenance | `repo-eval-history` and `docs/evaluation-history.md` | artifact retention, lookup and runner integration tests |
| Plugin topology | `.claude-plugin/`, `.agents/`, `plugins/` manifests and hooks, `package.json` Pi resources | `plugins/manifests.test.mjs` |
| ESLint rules | `eslint/` | build, consumer contract, Vitest rules |
| Shared Renovate preset | `renovate-preset.json` (`github>jlapenna/repo-tools//renovate-preset`) | `renovate-preset.test.mjs` and Renovate config validation in consumers |
| Public interface inventory | package and skill manifests | generated `docs/interfaces.md` check |

## Runtime-Neutral Boundary

Published Repo Tools commands and plugins may inspect repository state and
coordinate generic Git/GitHub operations. The contributor hooks in this
repository configure its own workers. Published tools must not contain:

- agent identity or session ownership;
- Agent LCARS dispatch/runtime behavior, apart from the event subscriptions
  used for waiting (below);
- consumer-specific branch protection or deployment policy;
- copied skill bodies inside consumer repositories.

Waiting is the one place the tools use Agent LCARS directly: `repo-watch-prs`,
`github-ci-monitor` and `land-pr` subscribe the calling session to LCARS
events with the `lcars` CLI. None of them polls. When the CLI, the host's
delivery agent or a live session is missing, they say so and the skill falls
back to GitHub CLI's own `gh pr checks --watch` and `gh run watch`.

Agent LCARS may invoke these tools, while Homelab and application repositories
may consume them. Those systems own their local authorization and operational
decisions.

## Change Shape

- Keep a command and its regression test adjacent in `bin/` where practical.
- Put cross-repository decision guidance in a skill, not a command help dump.
- Keep provider manifests as projections of the same plugin source.
- Regenerate `docs/interfaces.md` after package or skill interface changes.
- Preserve machine-readable output and exit semantics; callers compose these
  tools in hooks and automation.

## Proof Ladder

1. Run the focused command, manifest, or rule test while iterating.
2. Run `pnpm test:docs` for documentation/interface changes.
3. Run `pnpm test` for the complete command, plugin, build, and lint-rule gate.
4. Require protected CI on the exact PR head.
5. Validate behavior in a consumer only when the change affects an integration
   contract; consumer deployment remains outside this repository.
