# Scheduled skill-eval jobs

Read from [skill-evals](../SKILL.md) before adding or changing a scheduled
`repo-skill-evals-job`.

Keep existing job wrappers until the scheduler’s runner image or installation
provides `repo-skill-evals-job` on `PATH`. The command takes the suite options
(`--root`, `--evals-root`, `--runs`) and runs the evaluator at most once per
work directory:

```bash
TMPDIR=/tmp repo-skill-evals-job --root .agents/skills [--runs 3] [--shard 1/2] \
  [--history-remote garage:eval-history --history-rclone-config FILE]
```

- The work directory is `${TMPDIR:-/tmp}/skill-evals`. A `baseline.json`
  there (the previous run's result data) is passed as `--baseline`.
- The report is published to `report/result.json` and `report.md` only after
  the evaluator exits 0, 1 or 2 and its report matches that status. Any other
  status (a signal or crash) returns that status with the last 40 log lines
  and publishes nothing.
- A second call never evaluates again. It returns the recorded outcome, or
  exits 75 while the first invocation is unfinished or was interrupted. Wait
  for the original command; never remove `invocation/` to force a rerun.
- `--shard I/N` scores one of N skill groups balanced by case count, so a
  suite that outgrows one job's timeout runs as N jobs.
- Runner options default to `--ablation with-without --max-cost-usd 12 -j 2`;
  options after `--` replace them.
