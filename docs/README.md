# Documentation Index

Use the smallest source that owns the question.

| Need | Document |
| --- | --- |
| Understand component and consumer boundaries | [`../ARCHITECTURE.md`](../ARCHITECTURE.md) |
| Browse commands and skills | [`interfaces.md`](interfaces.md) (generated) |
| Learn package capabilities and installation | [`../README.md`](../README.md) |
| Safely create or remove a worktree | [`../plugins/repo-tools/skills/worktree-hygiene/SKILL.md`](../plugins/repo-tools/skills/worktree-hygiene/SKILL.md) |
| Monitor CI and auto-merge | [`../plugins/repo-tools/skills/github-ci-monitor/SKILL.md`](../plugins/repo-tools/skills/github-ci-monitor/SKILL.md) |
| Carry a PR through merge | [`../plugins/repo-tools/skills/land-pr/SKILL.md`](../plugins/repo-tools/skills/land-pr/SKILL.md) |
| Choose proportionate tests and checks | [`../plugins/repo-tools/skills/testing-policy/SKILL.md`](../plugins/repo-tools/skills/testing-policy/SKILL.md) |
| Maintain agent context, documentation, and skills | [`../plugins/repo-tools/skills/harness-maintenance/SKILL.md`](../plugins/repo-tools/skills/harness-maintenance/SKILL.md) |
| Continue authorized work while the user is unavailable | [`../plugins/repo-tools/skills/autonomous-work/SKILL.md`](../plugins/repo-tools/skills/autonomous-work/SKILL.md) |
| Maintain Renovate updates | [`../plugins/repo-tools/skills/renovate-maintenance/SKILL.md`](../plugins/repo-tools/skills/renovate-maintenance/SKILL.md) |
| Score a repository's skills or check their eval coverage | [`../plugins/repo-tools/skills/skill-evals/SKILL.md`](../plugins/repo-tools/skills/skill-evals/SKILL.md) |
| Configure the five native eval runners | [`skill-eval-native-harnesses.md`](skill-eval-native-harnesses.md) |
| Integrate another harness with the shared eval definitions | [`skill-eval-adapters.md`](skill-eval-adapters.md) |
| Find and retain regular evals and discarded experiments | [`evaluation-history.md`](evaluation-history.md) |
| Build, publish, deploy or review a Homelab service repository | [`../plugins/repo-tools/skills/service-repo/SKILL.md`](../plugins/repo-tools/skills/service-repo/SKILL.md) |
| Analyze or clean up complexity, legacy paths, diagnostics, hand-rolled infrastructure, or a combination | [`../plugins/repo-tools/skills/complexity-sweep/SKILL.md`](../plugins/repo-tools/skills/complexity-sweep/SKILL.md) |

Command implementation lives in `bin/`, apart from the commands the plugin also bundles under `plugins/repo-tools/scripts/` (`package.json` `bin` maps each one); regression tests live in `bin/`; shared ESLint
behavior lives in `eslint/`; provider manifests and skills live in `plugins/`.
Link new durable guides here. Regenerate the interface inventory through
`repo-docs` rather than editing it manually.
