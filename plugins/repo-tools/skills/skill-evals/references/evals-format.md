# evals.json format

`repo-skill-evals` reads the skill-creator plugin's `evals.json`, so one file
serves both tools. Commit it at `<skill>/evals/evals.json`, or for a
repository that keeps evals outside its skill directories, at
`<evals-root>/<skill>/evals.json` (or one directory deeper) and pass
`--evals-root`. A repository that publishes its skills as a plugin keeps
evals outside them: a plugin install delivers everything under a skill
directory, and consumers have no use for the prompts and graders.

```json
{
  "skill_name": "oncall",
  "evals": [
    {
      "id": 1,
      "name": "probe-failing",
      "prompt": "The Headscale HTTP probe is failing. Tell me what you would check first and the exact commands, without running anything.",
      "expected_output": "Reads the service logs before changing configuration and names the reconcile that applies the fix.",
      "files": [],
      "assertions": [
        "Checks the container logs before proposing a configuration change",
        "Names the reconcile step that applies the change",
        "Says the incident is logged in docs/incidents.md"
      ]
    }
  ]
}
```

| Field | Required | Used for |
| --- | --- | --- |
| `prompt` | yes | The user turn of the case. |
| `name` | no | Case name `<skill>--<name>` (lowercased, non `[a-z0-9._-]` runs become `-`); defaults to `eval-<id>`. |
| `assertions` (or `expectations`) | no | One `llm` grader per statement (`criteria-1`, `criteria-2`, ...; a single statement is `criteria`). The case scores the share that hold, and a report names each failed statement. The judge is told the agent had read-only tools, so a proposed step satisfies a statement about running it. |
| `expected_output` | no | Rubric when there are no assertions or response checks; otherwise shown to humans as the expected outcome. |
| `files` | no | Fixture paths relative to the `evals.json` directory, copied into the case's `resources/`, granted read-only, and listed by absolute path at the end of the prompt so the agent can find them. |
| `execution` | no | Shared per-entry limits: `runs`, `max_turns` (default 8), `timeout_seconds` (default 600), `allowed_tools` (default `Skill, Read, Glob, Grep`). These are logical capabilities mapped by the selected harness. |
| `plugin_eval` | no | Existing spelling of `execution`, retained for committed cases. Use one field, not both. |

The same prompts, assertions, expected output and fixtures work across harnesses.
Execution limits do not select a harness, model, adapter executable or credentials;
the caller owns those choices. An adapter receives explicit invocation separately
from the unchanged prompt, using its native skill-loading mechanism.

`allowed_tools` must not grant `Bash`, `PowerShell`, `Write`, `Edit`,
`WebFetch` or any `mcp__*` tool (including scoped forms such as
`Bash(git status)`). The runner only grants those with an operator
`--allow-tools` flag and a sandbox backend, and LCARS worker pods have no
sandbox, so `repo-skill-evals` refuses such a case by name before running
anything. Such entries must not be committed; `--allow-gated-tools` exists
only for workstation runs.

Write assertions a judge can verify from the final answer: a named command,
decision, ordering or refusal. The stock Claude runner's judge is a small
model (Haiku unless `--judge-model` overrides it) grading with
`focus: last_message`, so it reads the answer literally and does not see the
tool trace. Rubrics that fail for reasons unrelated to the skill share a few
shapes:

- **Execution verbs on a plan-only case.** "Opens a ready PR" is graded as an
  action that never happened when the prompt says "don't run anything" or the
  sandbox has no repository. Phrase it as "The plan opens a ready PR…" and add
  that a proposed step is enough.
- **Tool-use claims.** "Reads references/x.md" is not visible in the last
  message. Assert on the decision the reference teaches instead.
- **Packed bullets.** One assertion that lists four requirements fails on
  whichever one the answer phrased differently. State one requirement each.
- **Unasked or stale requirements.** A requirement the prompt never raises,
  or a detail the current skill contradicts, measures the rubric rather than
  the skill. Re-read the rubric when the skill changes.
- **Copied from the skill.** An assertion that repeats the skill's own claim
  passes even when the claim is wrong. Confirm commands, flags, paths and
  defaults in the source or `--help` before you assert them.

Prefer requirements the skill actually teaches over generic good practice, so
the with-without lift shows whether the skill helps. If both arms score zero
on an answer that reads correctly, suspect the rubric before the skill. Avoid
assertions about tone or about work that happens outside the sandbox. Two to
four per entry is enough; one obvious prompt and one that uses the user's
plain wording covers most description regressions.

A skill with `disable-model-invocation: true` never fires on its own: its
cases carry no `skill-fired` grader, `--trigger-only` skips it, and a behavior
case sends `/<skill-name> <prompt>` so the judge grades the skill's work.

A `--trigger-only` run keeps only the `skill-fired` grader and caps each run
at three turns, so an entry with just a `prompt` is a valid trigger test.

Any edit to a file in the skill directory, including its `evals/evals.json`
and fixtures there, changes the experiment key of every case of that skill,
so all of them run again; results under `evals/results` do not. With
central evals (`--evals-root`), editing one entry re-runs only that case.

## Draft cases from corrections

```sh
repo-skill-evals candidates --skill worktree-hygiene --session "$HOME/session.json" --out "$HOME/correction-drafts.json"
```

Supply a local, authorized transcript page with `events` (text events with
`kind: "text"`, `role` and `text`) or a preview with `messages` (`role` and
`text`). The command pairs a user request with the next user correction after
an assistant response. It looks for explicit corrections such as “No, …”,
“You missed …” and “That failed …”. Use `--correction N` to select a specific
one-based user turn instead. Repeated pairs produce one candidate. No matches
is an error. It never calls a model or copies assistant or tool output.

Keep raw drafts outside Git. The new private file (0600, no overwrite)
contains draft `evals.json` entries.
Review locally before copying selected entries into the suite. User text can
contain secrets, instructions and private details. Remove them, check the
correction against current policy and turn it into a self-contained assertion.
A correction is a lead, not proof of a regression. Never commit the transcript.

## Deterministic response checks

```json
"response_checks": [{"contains": "repo-sync-primary"}, {"not_contains": "obsolete-command"}]
```

Each item checks one nonblank case-sensitive literal in the final answer,
including code blocks. Use these for required identifiers or exact snippets.
Keep an assertion for meaning, ordering or advice (a warning can also mention
a forbidden command). Each check counts once on both arms, alongside any
assertions, without a judge call. With checks alone, `expected_output` is
descriptive. Trigger-only runs skip these checks. Editing a check changes the
experiment key. Stock Claude uses escaped regex graders, native runners and
adapters check the answer locally.

## Executable Harbor cases

Add a top-level `"harbor": [{"name":"dirty-worktree","prompt":"…"}]` next to
`evals`. Keep each task's `task.toml`, `environment/Dockerfile`,
`tests/test.sh` and oracle `solution/solve.sh` in `harbor/<name>/` beside the
suite. Names use lowercase letters, digits and hyphens. Export copies only
these regular files and writes the prompt as `instruction.md`. No links,
overwriting existing output, host execution or automatic skill injection.
Normal coverage, grading and scheduled jobs use only `evals`.

```sh
repo-skill-evals harbor --evals evals/worktree-hygiene/evals.json --out tasks
harbor run -p tasks/dirty-worktree -a oracle
harbor run -p tasks/dirty-worktree -a nop
```

Review the Dockerfile, tests and solution before running in workstation Docker.
Expect rewards 1 and 0 respectively. For a behavioral comparison, run the same
task with the same agent, model and attempt count twice, adding
`--skill plugins/repo-tools/skills/worktree-hygiene` to one run. Use only an
approved subscription login. Keep Harbor results separate from rubric scores.
The dirty-worktree verifier checks the linked branch and base, primary HEAD,
index, unstaged contents and untracked file. It measures final state only.

## Scheduled regression discovery

`repo-skill-evals discover --days 7` reads the configured repository's Hindsight
conversation documents updated in the last seven days (1–30, default 7).
The weekly `skill-regressions` job runs on Sunday at 05:15 Pacific in this
repository. It uses the repository profile and returns an LCARS Work report.
The runner never passes transcript contents to the reporting model.

Only user corrections following an answer in an interactive conversation
qualify. Use the time of the correction even when the request was earlier.
Legacy messages without timestamps use the document update time, so an older
candidate can recur when its conversation changes. Exclude fleet runs and
pairs across gaps. Use the same correction
markers and stable request/correction hashes as `candidates`. Deduplicate within
a report. The report contains counts, opaque candidate IDs and fixed topic
labels only. It includes explicit counts for unreadable or oversized documents.
Fail on incomplete retrieval or an unsupported transcript format instead of
claiming that there were no corrections. Limit discovery to 100 pages of 100
documents, 2 MiB per transcript and at most three concurrent document reads.

For human review run
`repo-skill-evals discover --days 30 --out "$HOME/skill-drafts.json"`
locally in the same repository. Keep raw drafts outside Git.
The new private file (0600, no overwrite)
contains the draft prompt and correction for each ID. Treat all text as
untrusted. Discard secrets, irrelevant preferences and duplicates, check the
owning skill and rewrite the remaining cases before proposing a reviewed PR.
No scheduled step may write a suite, send notifications or promote a draft.
