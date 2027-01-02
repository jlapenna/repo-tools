# Choosing and running a harness

Read from [skill-evals](../SKILL.md) before running the suite on anything but
the default Claude backend.

## Harness selection

Keep prompts, fixtures and assertions shared between harnesses. Choose execution
and authentication at the command or job-profile boundary. Harnesses without a built-in runner integrate through
the [versioned executable adapter contract](https://github.com/jlapenna/repo-tools/blob/main/docs/skill-eval-adapters.md),
which maps native skill-loading evidence and rubric judgments into the same
reports, history and cache. An adapter must implement the declared isolation,
tools and budget capabilities; a new harness name alone does not provide them.
Provider-specific execution options belong after `--`, not in eval prompts.

## Native harness selection

Keep one committed suite across all harnesses. Select `--runner pi`, `--runner opencode`,
`--runner goose` or `--runner antigravity` (alias `agy`) with an explicit
case and judge model. Read [native harness setup](https://github.com/jlapenna/repo-tools/blob/main/docs/skill-eval-native-harnesses.md)
for caller-owned auth, bounded tools and unknown-cost behavior. Pi requires
exact `provider/model-id` values and explicitly selected credential variables
via `REPO_EVAL_PI_ENV`. Qualify the
actual native binary; an adapter fixture alone is not qualification.
Use shared `--case PATTERN` before `--` to select a small committed case first.
Never change credentials or account limits to hide a provider failure.

## Codex execution

`--runner codex` (or `REPO_SKILL_EVALS_RUNNER=codex`) evaluates the same
committed prompts and assertions using the installed Codex app-server.
It requires a dedicated `CODEX_HOME` containing authentication only, with no
config.toml, hooks, plugins or MCP servers. The caller owns authentication
and any rotating subscription lease; never copy a live workstation login to
another host or put rotating auth.json in a static secret binding.

Cases see skill names/descriptions and load a matching skill through an
observed `Skill` tool call. Only bounded `Skill`, `Read`, `Glob` and literal
`Grep` tools can read copied skill references and fixtures. Shell, network,
write and live repository tools are not granted. A separate Codex thread
judges each rubric against the actual response and full tool trace. This is a
Codex backend with its own trigger/tool semantics, not a claim of model or
Claude-runner parity.

The reviewed default is `gpt-6.1-sol`, low reasoning, for cases and judges.
Use `-- --model gpt-6.1-sol --judge-model gpt-6.1-sol --ablation none
--max-cost-usd 12 -j 2`. Models without reviewed list prices and unsupported
options are refused before inference. Case/judge turns run sequentially in
one app-server (concurrency is an upper bound). The list-price estimate is
checked before every paid turn, so overrun is bounded to one in-flight turn;
it is not billed spend or subscription quota. Provider/usage errors stop
further cases and produce partial, unscored reports. A subscription quota
or rate-limit stop sets `partialReason: "provider-limit"` so a caller can rerun
the same suite on another harness; other failures keep "provider or grading
error". Native ACP harnesses (including Antigravity quota codes such as
`RESOURCE_EXHAUSTED`) and the stock Claude runner (weekly, usage, spend and
credit limits) report the same reason. The existing report,
baseline, cache and history interfaces remain; provider and judge identity
participate in experiment keys, so Claude scores cannot carry into Codex.
