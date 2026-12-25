import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { test } from "node:test";

const preset = JSON.parse(
  readFileSync(new URL("./renovate-preset.json", import.meta.url), "utf8"),
);
const rules = preset.packageRules;
const nonMajorTypes = ["minor", "patch", "digest"];

test("non-major updates, including 0.x minors, automerge", () => {
  const rule = rules.find((r) => r.groupSlug === "all-minor-patch");
  assert.ok(rule, "grouped non-major rule exists");
  assert.deepEqual(
    [...rule.matchUpdateTypes].sort(),
    [...nonMajorTypes].sort(),
  );
  assert.equal(rule.automerge, true);
  for (const key of [
    "matchCurrentVersion",
    "matchCurrentValue",
    "matchIsBreaking",
  ]) {
    assert.equal(
      rule[key],
      undefined,
      `${key} would carve 0.x or breaking-classified updates out of automerge`,
    );
  }
});

test("pin updates automerge without joining the grouped non-major PR", () => {
  for (const type of ["pin", "pinDigest"]) {
    const matching = rules.filter((r) => r.matchUpdateTypes?.includes(type));
    assert.ok(matching.length > 0, `a rule matches ${type}`);
    const policy = Object.assign({}, ...matching);
    assert.equal(policy.automerge, true, `${type} automerges`);
    assert.notEqual(policy.draftPR, true, `${type} opens ready`);
    assert.equal(policy.groupSlug, undefined, `${type} keeps its own branch`);
  }
});

test("no rule disables automerge for non-major update types", () => {
  for (const rule of rules) {
    if (rule.automerge !== false) continue;
    const types = rule.matchUpdateTypes ?? [];
    assert.ok(
      types.length > 0,
      `automerge:false rule must be scoped by update type: ${rule.description}`,
    );
    for (const type of types) {
      assert.ok(
        !nonMajorTypes.includes(type),
        `rule disables automerge for ${type}: ${rule.description}`,
      );
    }
  }
});

test("compatible updates open on one whole day a week, the service template at any time", () => {
  const grouped = rules.find((r) => r.groupSlug === "all-minor-patch");
  assert.equal(grouped.schedule.length, 1);
  const [minute, hour, dayOfMonth, month, weekday] =
    grouped.schedule[0].split(" ");
  // A window of hours can be missed by Mend's hosted runs (repo-tools#188).
  assert.deepEqual([minute, hour, dayOfMonth, month], ["*", "*", "*", "*"]);
  assert.match(weekday, /^[0-6]$/);

  const template = rules.find((r) => r.groupSlug === "service-template");
  assert.ok(rules.indexOf(template) > rules.indexOf(grouped));
  assert.deepEqual(template.schedule, ["at any time"]);

  // Pins and majors never match the grouped rule, so they keep no schedule.
  for (const rule of rules) {
    if (rule === grouped || rule === template) continue;
    assert.equal(rule.schedule, undefined, rule.description);
  }
});

test("PR titles keep one semantic style so a closed update stays closed", () => {
  // Renovate ignores a closed PR by branch plus title; `auto` re-detects the
  // style from main's history and flips titles, re-proposing rejected updates.
  assert.equal(preset.semanticCommits, "enabled");
  for (const key of [
    "semanticCommits",
    "commitMessagePrefix",
    "commitMessageLowerCase",
  ]) {
    for (const rule of rules) {
      assert.equal(rule[key], undefined, `${key} in: ${rule.description}`);
    }
  }
  assert.equal(preset.commitMessagePrefix, undefined);
  assert.equal(preset.commitMessageLowerCase, undefined);
});

test("major updates open as drafts without automerge", () => {
  const rule = rules.find((r) => r.matchUpdateTypes?.includes("major"));
  assert.equal(rule?.draftPR, true);
  assert.equal(rule?.automerge, false);
});

test("the service template auto-merges compatible bumps without overriding the major gate", () => {
  const template = "https://github.com/jlapenna/service-template.git";
  const policyFor = (updateType) =>
    Object.assign(
      {},
      ...rules.filter(
        (rule) =>
          (!rule.matchManagers || rule.matchManagers.includes("copier")) &&
          (!rule.matchPackageNames ||
            rule.matchPackageNames.includes(template)) &&
          (!rule.matchUpdateTypes ||
            rule.matchUpdateTypes.includes(updateType)),
      ),
    );

  assert.equal(policyFor("patch").groupSlug, "service-template");
  assert.equal(policyFor("patch").automerge, true);
  assert.equal(policyFor("minor").automerge, true);
  assert.equal(policyFor("major").draftPR, true);
  assert.equal(policyFor("major").automerge, false);
});

// Evaluate only the age rule's documented manager/name/source selectors, so
// examples exercise the configured exemption scope rather than pinning strings.
function releaseAgeFor({ packageName, sourceUrl, manager = "npm" }) {
  let age;
  for (const rule of rules) {
    if (rule.minimumReleaseAge === undefined) continue;
    if (rule.matchManagers && !rule.matchManagers.includes(manager)) continue;
    if (
      rule.matchPackageNames &&
      !rule.matchPackageNames.some((pattern) =>
        matchesGlob(packageName, pattern),
      )
    )
      continue;
    if (
      rule.matchSourceUrls &&
      (!sourceUrl ||
        !rule.matchSourceUrls.some((pattern) =>
          matchesGlob(sourceUrl, pattern),
        ))
    )
      continue;
    age = rule.minimumReleaseAge;
  }
  return age;
}

test("first-party releases bypass age by publisher, source, or image namespace", () => {
  const cases = [
    { packageName: "jlapenna/repo-tools" },
    { packageName: "@jlapenna/repo-tools" },
    { packageName: "@jlapenna/fleet-runtime" },
    { packageName: "@supersprinklesracing/shared" },
    {
      packageName: "published-unscoped",
      sourceUrl: "https://github.com/jlapenna/published-unscoped",
    },
    {
      packageName: "published-unscoped",
      sourceUrl: "https://github.com/supersprinklesracing/published-unscoped",
    },
    { packageName: "ghcr.io/jlapenna/runner", manager: "dockerfile" },
    { packageName: "docker.io/jlapenna/runner", manager: "dockerfile" },
    {
      packageName: "docker-registry.lan.jlapenna.net/homelab-runner",
      manager: "dockerfile",
    },
    {
      packageName: "us-central1-docker.pkg.dev/agent-lcars/images/runner",
      manager: "dockerfile",
    },
    { packageName: "local/runner", manager: "dockerfile" },
  ];
  for (const dependency of cases) {
    assert.equal(
      releaseAgeFor(dependency),
      "0 days",
      JSON.stringify(dependency),
    );
  }
});

test("third-party npm releases retain the default even in a first-party consumer", () => {
  for (const dependency of [
    { packageName: "react", sourceUrl: "https://github.com/facebook/react" },
    { packageName: "@nx/devkit", sourceUrl: "https://github.com/nrwl/nx" },
    { packageName: "@jlapenna-lookalike/pkg" },
    { packageName: "jlapenna-lookalike/repo-tools" },
    {
      packageName: "unrelated",
      sourceUrl: "https://github.com/jlapenna-lookalike/unrelated",
    },
  ]) {
    assert.equal(
      releaseAgeFor(dependency),
      "1 day",
      JSON.stringify(dependency),
    );
  }
});

test("Renovate age values use its duration-string schema, not pnpm numbers", () => {
  for (const rule of rules) {
    if (
      rule.minimumReleaseAge !== undefined &&
      rule.minimumReleaseAge !== null
    ) {
      assert.equal(typeof rule.minimumReleaseAge, "string");
    }
  }
});

test("npm lock file maintenance passes release age without dropping --before", () => {
  // Lock file maintenance has no release timestamp; timestamp-required would
  // hold renovate/stability-days pending forever wherever native auto-merge
  // cannot bypass it. Only the npm manager's package managers enforce the age
  // themselves (npm --before, pnpm 11+), so the opt-out is scoped to npm.
  const optional = rules.filter(
    (r) => r.minimumReleaseAgeBehaviour === "timestamp-optional",
  );
  assert.equal(optional.length, 1);
  assert.deepEqual(optional[0].matchManagers, ["npm"]);
  assert.deepEqual(optional[0].matchUpdateTypes, ["lockFileMaintenance"]);
  assert.equal(preset.minimumReleaseAgeBehaviour, undefined);
  assert.equal(
    preset.lockFileMaintenance.minimumReleaseAgeBehaviour,
    undefined,
  );
  // Renovate derives npm's --before cutoff from minimumReleaseAge, so the
  // lock file maintenance path must not clear it.
  assert.equal(preset.lockFileMaintenance.minimumReleaseAge, undefined);
  for (const rule of rules) {
    if (!rule.matchUpdateTypes?.includes("lockFileMaintenance")) continue;
    assert.ok(
      !("minimumReleaseAge" in rule),
      `rule would drop npm --before for lock file maintenance: ${rule.description}`,
    );
  }
  assert.equal(releaseAgeFor({ packageName: "react" }), "1 day");
  assert.ok(
    preset.logLevelRemap?.some(
      (remap) =>
        remap.newLogLevel === "info" &&
        remap.matchMessage.includes(
          "minimumReleaseAgeBehaviour=timestamp-optional",
        ),
    ),
    "timestamp-optional warning is demoted from the Dependency Dashboard",
  );
});

test("vendored skills are not version-pinned by Renovate", () => {
  // agent-lcars' vendored-skill-sync workflow copies the whole upstream skill
  // directory; a Renovate pin on one file would fight that copy.
  const vendored = [
    ".agents/skills/use-modern-go/scripts/VERSION",
    ".agents/skills/use-modern-go/SKILL.md",
  ];
  for (const manager of preset.customManagers ?? []) {
    for (const pattern of manager.managerFilePatterns ?? []) {
      const regex = pattern.startsWith("/")
        ? new RegExp(pattern.slice(1, pattern.lastIndexOf("/")))
        : null;
      for (const file of vendored) {
        assert.ok(
          regex ? !regex.test(file) : !file.endsWith(pattern),
          `${pattern} manages vendored ${file}`,
        );
      }
    }
  }
});

test("annotated version pins are found in .env files and workflows", () => {
  const [manager] = preset.customManagers;
  const pattern = new RegExp(manager.matchStrings[0]);
  const files = (file) =>
    manager.managerFilePatterns.some((p) =>
      new RegExp(p.slice(1, -1)).test(file),
    );
  assert.ok(files("apps/runner-autoscaler/runner-image/repo-checks.env"));
  assert.ok(files(".github/workflows/gitleaks.yml"));
  assert.ok(!files("src/index.ts"));
  const env = pattern.exec(
    "# renovate: datasource=github-releases depName=gitleaks/gitleaks\nGITLEAKS_VERSION=8.30.1\n",
  );
  assert.equal(env?.groups.depName, "gitleaks/gitleaks");
  assert.equal(env?.groups.currentValue, "8.30.1");
  const yaml = pattern.exec(
    "          # renovate: datasource=github-releases depName=hashicorp/terraform versioning=semver\n          terraform_version: 'v1.16.5'\n",
  );
  assert.equal(yaml?.groups.currentValue, "1.16.5");
  assert.equal(yaml?.groups.versioning, "semver");
  assert.equal(pattern.exec("GITLEAKS_VERSION=8.30.1\n"), null);
});

test("annotated pins also cover Dockerfiles and shell scripts", () => {
  const [versions] = preset.customManagers;
  const pattern = new RegExp(versions.matchStrings[0]);
  const files = (file) =>
    versions.managerFilePatterns.some((p) =>
      new RegExp(p.slice(1, -1)).test(file),
    );
  for (const file of [
    "Dockerfile",
    "tools/sandbox/Dockerfile",
    "calibre-manager/Dockerfile",
    "images/app.dockerfile",
    "workshop/scripts/restore-cad-tools.sh",
  ]) {
    assert.ok(files(file), file);
  }
  assert.ok(!files("Dockerfile.md/README"));
  const dockerfile = pattern.exec(
    "# renovate: datasource=github-releases depName=bambulab/BambuStudio versioning=loose\nARG BAMBU_STUDIO_VERSION=02.08.02.61\n",
  );
  assert.equal(dockerfile?.groups.currentValue, "02.08.02.61");
  assert.equal(dockerfile?.groups.versioning, "loose");
  const shell = pattern.exec(
    '  # renovate: datasource=github-releases depName=twpayne/chezmoi\n  local chezmoi_version="2.72.0" chezmoi_arch\n',
  );
  assert.equal(shell?.groups.currentValue, "2.72.0");
  // Release tags carry a leading v that the pinned value omits.
  assert.equal(versions.extractVersionTemplate, "^v?(?<version>.+)$");
});

test("annotated commit pins track a branch head or a tag's commit", () => {
  const commits = preset.customManagers[1];
  const pattern = new RegExp(commits.matchStrings[0]);
  const branch = pattern.exec(
    "# renovate: datasource=git-refs depName=https://github.com/redis/redis branch=7.2\nrevision=7b675ccb1edec68a2fb228043d8fb9772ff93094\n",
  );
  assert.equal(branch?.groups.datasource, "git-refs");
  assert.equal(
    branch?.groups.depName,
    "https://github.com/redis/redis",
  );
  assert.equal(branch?.groups.currentValue, "7.2");
  assert.equal(
    branch?.groups.currentDigest,
    "7b675ccb1edec68a2fb228043d8fb9772ff93094",
  );
  const tag = pattern.exec(
    "# renovate: datasource=github-tags depName=voska/bambu tag=v0.3.0\nARG BAMBU_COMMIT=fb87bfaee870d4d9b05262fc386a644b7c395c5c\n",
  );
  assert.equal(branch?.groups.branch, "branch");
  assert.equal(tag?.groups.branch, undefined);
  assert.equal(
    commits.versioningTemplate,
    "{{#if branch}}exact{{else}}semver-coerced{{/if}}",
  );
  assert.equal(tag?.groups.currentValue, "v0.3.0");
  assert.equal(
    tag?.groups.currentDigest,
    "fb87bfaee870d4d9b05262fc386a644b7c395c5c",
  );
  assert.deepEqual(
    commits.managerFilePatterns,
    preset.customManagers[0].managerFilePatterns,
  );
  // A version annotation without branch= or tag= belongs to the version manager alone.
  assert.equal(
    pattern.exec(
      "# renovate: datasource=github-releases depName=gitleaks/gitleaks\nGITLEAKS_VERSION=8.30.1\n",
    ),
    null,
  );
  assert.equal(
    new RegExp(preset.customManagers[0].matchStrings[0]).exec(branch.input),
    null,
  );
});

test("annotated pins open their own PRs, outside the grouped non-major PR", () => {
  for (const manager of preset.customManagers) {
    // The .repo-tools.json version is not an annotated pin; it joins the
    // other repo-tools pins (tested below).
    if (manager.managerFilePatterns.includes("/^\\.repo-tools\\.json$/")) continue;
    assert.equal(manager.depTypeTemplate, "annotated-pin");
  }
  const group = rules.findIndex((r) => r.groupSlug === "all-minor-patch");
  const own = rules.findIndex((r) =>
    r.matchDepTypes?.includes("annotated-pin"),
  );
  assert.ok(own > group, "the ungrouping rule must follow the group rule");
  assert.equal(rules[own].groupName, null);
  assert.equal(rules[own].groupSlug, null);
  assert.equal(rules[own].automerge, undefined);
});

test("a new Python minor opens its own PR, so missing wheels cannot block the grouped PR", () => {
  const group = rules.findIndex((r) => r.groupSlug === "all-minor-patch");
  const own = rules.findIndex((r) => r.groupSlug === "python");
  assert.ok(own > group, "the Python rule must follow the group rule");
  const rule = rules[own];
  // depName is `python` for the image, .python-version, setup-python and
  // requires-python; packageName is not.
  assert.deepEqual(rule.matchDepNames, ["python"]);
  assert.equal(rule.matchPackageNames, undefined);
  // Only the minor leaves the group: patch and digest refreshes of the
  // python image cannot lack wheels.
  assert.deepEqual(rule.matchUpdateTypes, ["minor"]);
  assert.equal(rule.groupName, "python");
  // It regroups and nothing else: the schedule and automerge stay the
  // grouped rule's, and no version is held.
  for (const key of [
    "automerge",
    "schedule",
    "allowedVersions",
    "enabled",
    "draftPR",
  ]) {
    assert.equal(rule[key], undefined, `${key} is not set`);
  }
});

test("hashed download pins move the release tag and the asset sha256 together", () => {
  const hashed = preset.customManagers[2];
  const pattern = new RegExp(hashed.matchStrings[0]);
  const block = pattern.exec(
    "      # renovate-sha256: datasource=github-release-attachments depName=gitleaks/gitleaks\n      GITLEAKS_VERSION: v8.30.1\n      GITLEAKS_SHA256: 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb\n",
  );
  assert.equal(block?.groups.datasource, "github-release-attachments");
  assert.equal(block?.groups.currentValue, "v8.30.1");
  assert.equal(
    block?.groups.currentDigest,
    "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
  );
  assert.equal(hashed.depTypeTemplate, "annotated-pin");
  // The renovate-sha256 marker keeps the version-only manager from extracting the same pin twice.
  assert.equal(
    new RegExp(preset.customManagers[0].matchStrings[0]).exec(block.input),
    null,
  );
  assert.equal(
    new RegExp(preset.customManagers[1].matchStrings[0]).exec(block.input),
    null,
  );
});

test("the .repo-tools.json version is looked up like every other repo-tools pin", async () => {
  const { renderConfig } = await import("./bin/adopt.mjs");
  const manager = preset.customManagers.find((m) =>
    m.managerFilePatterns.includes("/^\\.repo-tools\\.json$/"),
  );
  assert.ok(manager, "a manager reads .repo-tools.json");
  // The pre-commit hook and the github: package resolve jlapenna/repo-tools
  // through github-tags; the same datasource and package give one target.
  assert.equal(manager.datasourceTemplate, "github-tags");
  assert.equal(manager.depNameTemplate, "jlapenna/repo-tools");
  assert.equal(manager.depTypeTemplate, undefined, "joins the grouped PR");
  const written = renderConfig(
    { version: "5.3.0", "agent-automerge": { runner: "x-ci" } },
    "pre-commit",
  );
  const [pattern] = manager.matchStrings;
  // renderConfig writes the running package's version, whatever the input.
  assert.equal(
    new RegExp(pattern).exec(written)?.groups.currentValue,
    JSON.parse(written).version,
  );
  assert.equal(
    new RegExp(manager.extractVersionTemplate).exec("v5.4.0")?.groups.version,
    "5.4.0",
  );
});

test("a major repo-tools release moves every repo-tools pin in one PR", () => {
  const rule = rules.find(
    (r) =>
      r.matchPackageNames?.includes("jlapenna/repo-tools") &&
      r.matchUpdateTypes?.includes("major"),
  );
  assert.ok(rule?.groupSlug, "majors share one group");
  const majorPolicy = rules.find((r) => r.matchUpdateTypes?.join() === "major");
  assert.equal(majorPolicy.draftPR, true, "still opens as a draft");
});

test("Renovate keeps managing a branch the Agent LCARS App refreshed", () => {
  const author = "311841118+agent-lcars[bot]@users.noreply.github.com";
  const [entry] = preset.gitIgnoredAuthors;
  const regex = new RegExp(entry.slice(1, -1));
  assert.ok(regex.test(author));
  assert.ok(!regex.test(`x${author}`) && !regex.test("renovate@example.com"));
});

test("security fixes override consumer holds", () => {
  // Renovate copies this object into `force`; only an explicit enabled: true
  // overrides a packageRules entry that sets enabled: false.
  assert.equal(preset.vulnerabilityAlerts.enabled, true);
});

test("a moving base branch alone never rebases a Renovate branch", () => {
  const rebasesWhenBehind = ["auto", "behind-base-branch", "automerging"];
  assert.equal(preset.rebaseWhen, "conflicted");
  for (const rule of [...rules, preset.lockFileMaintenance]) {
    assert.ok(
      !rebasesWhenBehind.includes(rule.rebaseWhen),
      `rule rebases on every base move: ${rule.description}`,
    );
  }
});
