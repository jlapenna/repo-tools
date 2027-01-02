# Changelog

## [5.13.8](https://github.com/jlapenna/repo-tools/compare/v5.13.7...v5.13.8) (2027-01-02)


### Performance Improvements

* cut redundant subprocesses and /proc scans in worktree cleanup and primary sync ([#484](https://github.com/jlapenna/repo-tools/issues/484)) ([c1a365d](https://github.com/jlapenna/repo-tools/commit/c1a365d65c2c2c4396c03c6a37027ca7c0b8281c))

## [5.13.7](https://github.com/jlapenna/repo-tools/compare/v5.13.6...v5.13.7) (2027-01-02)


### Bug Fixes

* **skills:** correct audited guidance, harden evals and explain archive failures ([#482](https://github.com/jlapenna/repo-tools/issues/482)) ([677d3cd](https://github.com/jlapenna/repo-tools/commit/677d3cd83c9ee20c0c28ecc2d705329d86d54be6))

## [5.13.6](https://github.com/jlapenna/repo-tools/compare/v5.13.5...v5.13.6) (2026-12-31)


### Bug Fixes

* **land-pr:** retire superseded PRs and delegated Work after merge ([#480](https://github.com/jlapenna/repo-tools/issues/480)) ([8134707](https://github.com/jlapenna/repo-tools/commit/813470786bb2639c012f9443316328c7352e940c))

## [5.13.5](https://github.com/jlapenna/repo-tools/compare/v5.13.4...v5.13.5) (2026-12-31)


### Performance Improvements

* cut ci-times and worktree-retirement overhead and document PR title rule ([#478](https://github.com/jlapenna/repo-tools/issues/478)) ([c4efb77](https://github.com/jlapenna/repo-tools/commit/c4efb7711e987395c9d9d076ad1302451f13ef01))

## [5.13.4](https://github.com/jlapenna/repo-tools/compare/v5.13.3...v5.13.4) (2026-12-29)


### Bug Fixes

* **autonomous-work:** ignore negated or quoted handoff phrases in the stop hook ([#476](https://github.com/jlapenna/repo-tools/issues/476)) ([51993a5](https://github.com/jlapenna/repo-tools/commit/51993a59a090be2aa58360bb1747ecae6f706af5))

## [5.13.3](https://github.com/jlapenna/repo-tools/compare/v5.13.2...v5.13.3) (2026-12-29)


### Bug Fixes

* **session-history:** exclude subscription notices from user turn counts ([#474](https://github.com/jlapenna/repo-tools/issues/474)) ([7eb68b8](https://github.com/jlapenna/repo-tools/commit/7eb68b8cf7c3fc6f1e9c1ff8f62c395b6590939a))

## [5.13.2](https://github.com/jlapenna/repo-tools/compare/v5.13.1...v5.13.2) (2026-12-28)


### Bug Fixes

* **deps:** update all non-major dependencies ([#471](https://github.com/jlapenna/repo-tools/issues/471)) ([e697841](https://github.com/jlapenna/repo-tools/commit/e6978410393481cecddce343ae23bde96d596b49))

## [5.13.1](https://github.com/jlapenna/repo-tools/compare/v5.13.0...v5.13.1) (2026-12-27)


### Bug Fixes

* **worktree:** read all process directories in one pass during cleanup ([#469](https://github.com/jlapenna/repo-tools/issues/469)) ([2a3d4a4](https://github.com/jlapenna/repo-tools/commit/2a3d4a4c0c906a0dbb6e57c69d95c8d92a31af01))


### Tests

* **session-history:** verify transcript placement through symlink parents ([7ac733f](https://github.com/jlapenna/repo-tools/commit/7ac733ffc9c26101182bbd54d4023ea5841ed57a))
* verify session transcripts stay in the directory created through a symlink ([#466](https://github.com/jlapenna/repo-tools/issues/466)) ([7ac733f](https://github.com/jlapenna/repo-tools/commit/7ac733ffc9c26101182bbd54d4023ea5841ed57a))


### Miscellaneous Chores

* **jobs:** enable built-in LCARS jobs instead of copying them ([#467](https://github.com/jlapenna/repo-tools/issues/467)) ([c44df90](https://github.com/jlapenna/repo-tools/commit/c44df901b2ef72e2858a8093b622b3be8e4a65ec))
* **jobs:** enable the built-in LCARS jobs ([#468](https://github.com/jlapenna/repo-tools/issues/468)) ([a97a768](https://github.com/jlapenna/repo-tools/commit/a97a768704091b8d7e3eea6bb83f167c936d5d87))

## [5.13.0](https://github.com/jlapenna/repo-tools/compare/v5.12.0...v5.13.0) (2026-12-26)


### Features

* **session-history:** export recent agent sessions for retrospective jobs ([#464](https://github.com/jlapenna/repo-tools/issues/464)) ([82d8336](https://github.com/jlapenna/repo-tools/commit/82d83363aa333c05d0abaede1de14b4fe55db2c7))

## [5.12.0](https://github.com/jlapenna/repo-tools/compare/v5.11.1...v5.12.0) (2026-12-26)


### Features

* **ci-times:** catch slow creep and relabelled workflows ([#462](https://github.com/jlapenna/repo-tools/issues/462)) ([ce7366e](https://github.com/jlapenna/repo-tools/commit/ce7366e21ee68832fe0d2baa5ff40454261d79e4))

## [5.11.1](https://github.com/jlapenna/repo-tools/compare/v5.11.0...v5.11.1) (2026-12-26)


### Bug Fixes

* **autonomous-work:** recognise live waits and act on approvals ([#455](https://github.com/jlapenna/repo-tools/issues/455)) ([8ff7f77](https://github.com/jlapenna/repo-tools/commit/8ff7f771772f2827a623a002ba3f090d71a81569))


### Tests

* **ci-times:** reject incomplete job lists before reporting timings ([#460](https://github.com/jlapenna/repo-tools/issues/460)) ([12b0c23](https://github.com/jlapenna/repo-tools/commit/12b0c23ad3361ea3da95adec4e038e55e404dc82))
* **ci-times:** reject truncated job lists before publishing timings ([12b0c23](https://github.com/jlapenna/repo-tools/commit/12b0c23ad3361ea3da95adec4e038e55e404dc82))

## [5.11.0](https://github.com/jlapenna/repo-tools/compare/v5.10.0...v5.11.0) (2026-12-26)


### Features

* **ci-times:** name what made CI slower ([#457](https://github.com/jlapenna/repo-tools/issues/457)) ([ebd3805](https://github.com/jlapenna/repo-tools/commit/ebd38056412977149e5c7f51353aabf66f247ec7))

## [5.10.0](https://github.com/jlapenna/repo-tools/compare/v5.9.2...v5.10.0) (2026-12-26)


### Features

* **anti-slop-sweep:** look for sleeps and real backoff waits ([#456](https://github.com/jlapenna/repo-tools/issues/456)) ([ec36643](https://github.com/jlapenna/repo-tools/commit/ec36643ee0aa4907e8b15c621599e6d36f40f1cc))

## [5.9.2](https://github.com/jlapenna/repo-tools/compare/v5.9.1...v5.9.2) (2026-12-25)


### Bug Fixes

* **renovate-preset:** rebase Renovate branches only when they conflict ([#452](https://github.com/jlapenna/repo-tools/issues/452)) ([60ab10f](https://github.com/jlapenna/repo-tools/commit/60ab10f7396b7f15c86fb630db8f8119202626af))


### Documentation

* **land-pr:** push a review round's fixes together ([#453](https://github.com/jlapenna/repo-tools/issues/453)) ([55d0b37](https://github.com/jlapenna/repo-tools/commit/55d0b37bc68208b1c0d7ac0790fe7a76a09f93e6))

## [5.9.1](https://github.com/jlapenna/repo-tools/compare/v5.9.0...v5.9.1) (2026-12-25)


### Bug Fixes

* **open-design:** diagnose AGENT_AUTH_REQUIRED from a saved endpoint override ([#448](https://github.com/jlapenna/repo-tools/issues/448)) ([878857c](https://github.com/jlapenna/repo-tools/commit/878857ce67b33ddf281a6e3b032c6dc9d8996796))

## [5.9.0](https://github.com/jlapenna/repo-tools/compare/v5.8.3...v5.9.0) (2026-12-25)


### Features

* **renovate-preset:** open a new Python minor in its own PR ([#449](https://github.com/jlapenna/repo-tools/issues/449)) ([b597408](https://github.com/jlapenna/repo-tools/commit/b597408dee3b7c92a5bcd6cdf2d37f48666d0d9b))


### Tests

* **skill-evals:** add harder worktree handoff and recovery cases ([#447](https://github.com/jlapenna/repo-tools/issues/447)) ([a3da3a0](https://github.com/jlapenna/repo-tools/commit/a3da3a0495c766aabf39804cd1e17efb3aa2d4f8))

## [5.8.3](https://github.com/jlapenna/repo-tools/compare/v5.8.2...v5.8.3) (2026-12-24)


### Code Refactoring

* **hindsight:** share prefix selection and keep endpoint fields together ([#445](https://github.com/jlapenna/repo-tools/issues/445)) ([5ffc266](https://github.com/jlapenna/repo-tools/commit/5ffc266520c09e771fedf6c280174cb6b2141ac4))

## [5.8.2](https://github.com/jlapenna/repo-tools/compare/v5.8.1...v5.8.2) (2026-12-24)


### Code Refactoring

* remove redundant adopt, pnpm pin, infra paths and eval option copies ([#443](https://github.com/jlapenna/repo-tools/issues/443)) ([4627c5a](https://github.com/jlapenna/repo-tools/commit/4627c5a5c773745e86cd5d5960987aa56f5afa70))

## [5.8.1](https://github.com/jlapenna/repo-tools/compare/v5.8.0...v5.8.1) (2026-12-23)


### Bug Fixes

* **skill-evals:** catch missing Pi tools and share runner option parsing ([#441](https://github.com/jlapenna/repo-tools/issues/441)) ([1f50658](https://github.com/jlapenna/repo-tools/commit/1f5065827f610ff65074e3b4b518aeb68dbbe6f0))

## [5.8.0](https://github.com/jlapenna/repo-tools/compare/v5.7.0...v5.8.0) (2026-12-23)


### Features

* **skill-evals:** discover weekly corrections for human review ([#437](https://github.com/jlapenna/repo-tools/issues/437)) ([b2b09c1](https://github.com/jlapenna/repo-tools/commit/b2b09c1541bb361164afdc75234bab98f48fe8da))


### Bug Fixes

* **doctor:** check OpenCode file plugins configured with options ([#439](https://github.com/jlapenna/repo-tools/issues/439)) ([74c93bd](https://github.com/jlapenna/repo-tools/commit/74c93bddb58aeee09adb13ae55a19204e122eca4))
* isolate skill eval runs and verify OpenCode loader targets ([#436](https://github.com/jlapenna/repo-tools/issues/436)) ([ecf780f](https://github.com/jlapenna/repo-tools/commit/ecf780f3da15d0d868165bd8ad0ac537f026045e))


### Documentation

* **skill-evals:** keep private draft exports outside Git ([445ac25](https://github.com/jlapenna/repo-tools/commit/445ac25dfc0902138d6ad7f8579cf52f1ac8e9ed))
* **skill-evals:** keep raw conversation drafts outside Git ([#440](https://github.com/jlapenna/repo-tools/issues/440)) ([445ac25](https://github.com/jlapenna/repo-tools/commit/445ac25dfc0902138d6ad7f8579cf52f1ac8e9ed))

## [5.7.0](https://github.com/jlapenna/repo-tools/compare/v5.6.0...v5.7.0) (2026-12-23)


### Features

* **skill-evals:** draft cases from corrections, grade literals and export Harbor tasks ([#434](https://github.com/jlapenna/repo-tools/issues/434)) ([8e30680](https://github.com/jlapenna/repo-tools/commit/8e306803016cbcbdda66014a685d2eb8e6f547f4))

## [5.6.0](https://github.com/jlapenna/repo-tools/compare/v5.5.0...v5.6.0) (2026-12-23)


### Features

* support Pi skills, autonomous work, diagnostics and native evals ([#432](https://github.com/jlapenna/repo-tools/issues/432)) ([a5332e0](https://github.com/jlapenna/repo-tools/commit/a5332e01a296f0aaeb5e3c8d74cae8117ce6bdc9))


### Documentation

* reconcile runner, skill and command-location claims with code ([#431](https://github.com/jlapenna/repo-tools/issues/431)) ([6b134b2](https://github.com/jlapenna/repo-tools/commit/6b134b2017592078929ce315bfc147569502b9b2))

## [5.5.0](https://github.com/jlapenna/repo-tools/compare/v5.4.0...v5.5.0) (2026-12-22)


### Features

* **land-pr:** spec first in repositories that already keep specs ([#429](https://github.com/jlapenna/repo-tools/issues/429)) ([81c1d30](https://github.com/jlapenna/repo-tools/commit/81c1d30ead5d9cdda7e22efed645528d2914f985))

## [5.4.0](https://github.com/jlapenna/repo-tools/compare/v5.3.0...v5.4.0) (2026-12-21)


### Features

* **renovate:** move .repo-tools.json with the other repo-tools pins ([#427](https://github.com/jlapenna/repo-tools/issues/427)) ([15972cf](https://github.com/jlapenna/repo-tools/commit/15972cf8e99a5763d570c640121ea9e02c5a63bd))

## [5.3.0](https://github.com/jlapenna/repo-tools/compare/v5.2.1...v5.3.0) (2026-12-21)


### Features

* **adopt:** own the Agent LCARS auto-merge caller ([#422](https://github.com/jlapenna/repo-tools/issues/422)) ([9539cfc](https://github.com/jlapenna/repo-tools/commit/9539cfc333da75599920282e3bbe019f33d8732c))

## [5.2.1](https://github.com/jlapenna/repo-tools/compare/v5.2.0...v5.2.1) (2026-12-21)


### Bug Fixes

* **deps:** update all non-major dependencies to v2.6.0 ([#423](https://github.com/jlapenna/repo-tools/issues/423)) ([9b5f03e](https://github.com/jlapenna/repo-tools/commit/9b5f03e15f7cbc9c88aaa9210ea588aadbbc83e2))


### Miscellaneous Chores

* **deps:** lock file maintenance ([#424](https://github.com/jlapenna/repo-tools/issues/424)) ([10326c0](https://github.com/jlapenna/repo-tools/commit/10326c05948de7dae5de5ef560f22be6b8f87767))

## [5.2.0](https://github.com/jlapenna/repo-tools/compare/v5.1.0...v5.2.0) (2026-12-20)


### Features

* **worktree-hygiene:** treat an LCARS dispatch checkout as the task checkout ([#419](https://github.com/jlapenna/repo-tools/issues/419)) ([5a784a1](https://github.com/jlapenna/repo-tools/commit/5a784a1d74f9388bf4e0ea9d8f0ff5021d8329ca))

## [5.1.0](https://github.com/jlapenna/repo-tools/compare/v5.0.1...v5.1.0) (2026-12-20)


### Features

* **renovate-preset:** open compatible updates once a week ([#413](https://github.com/jlapenna/repo-tools/issues/413)) ([fb8139e](https://github.com/jlapenna/repo-tools/commit/fb8139e9c36f7ec2edc8f49f8afe1b09aa482c35))


### Bug Fixes

* **renovate-preset:** keep semantic PR titles so a closed update stays closed ([#418](https://github.com/jlapenna/repo-tools/issues/418)) ([61ee378](https://github.com/jlapenna/repo-tools/commit/61ee378f74170265bd4333401217e614e6942e20))

## [5.0.1](https://github.com/jlapenna/repo-tools/compare/v5.0.0...v5.0.1) (2026-12-18)


### Bug Fixes

* **lcars:** wait with lcars watch instead of the retiring session forms ([#414](https://github.com/jlapenna/repo-tools/issues/414)) ([a8ae928](https://github.com/jlapenna/repo-tools/commit/a8ae928b362d1aee16fa6ea2e9356c4e9c96c570))

## [5.0.0](https://github.com/jlapenna/repo-tools/compare/v4.26.9...v5.0.0) (2026-12-18)


### ⚠ BREAKING CHANGES

* **watch-prs:** repo-watch-prs rejects --poll and --interval and exits 3 with VERDICT UNSUBSCRIBED instead of polling; watch-review-round.sh is removed.

### Features

* **watch-prs:** wait only through LCARS subscriptions ([#412](https://github.com/jlapenna/repo-tools/issues/412)) ([46ba36e](https://github.com/jlapenna/repo-tools/commit/46ba36e2c8f60471b868814f034e3843c1f36f28))

## [4.26.9](https://github.com/jlapenna/repo-tools/compare/v4.26.8...v4.26.9) (2026-12-17)


### Bug Fixes

* **service-repo:** run private image checks on Homelab lanes ([#410](https://github.com/jlapenna/repo-tools/issues/410)) ([2f5948f](https://github.com/jlapenna/repo-tools/commit/2f5948f990186014f735c5f850eca0a08a828522))

## [4.26.8](https://github.com/jlapenna/repo-tools/compare/v4.26.7...v4.26.8) (2026-12-16)


### Bug Fixes

* **deps:** update all non-major dependencies to v8.76.0 ([#408](https://github.com/jlapenna/repo-tools/issues/408)) ([70290e7](https://github.com/jlapenna/repo-tools/commit/70290e7ca3c91bdc947b1c7b32d87636cfbea95d))


### Miscellaneous Chores

* **deps:** lock file maintenance ([#407](https://github.com/jlapenna/repo-tools/issues/407)) ([bd87872](https://github.com/jlapenna/repo-tools/commit/bd87872054e03a3a0a21182c50d404fa9ff156b6))

## [4.26.7](https://github.com/jlapenna/repo-tools/compare/v4.26.6...v4.26.7) (2026-12-13)


### Bug Fixes

* **deps:** update all non-major dependencies ([#405](https://github.com/jlapenna/repo-tools/issues/405)) ([5a786f4](https://github.com/jlapenna/repo-tools/commit/5a786f4050dc7c00d0f86515c54613a635ab6395))

## [4.26.6](https://github.com/jlapenna/repo-tools/compare/v4.26.5...v4.26.6) (2026-12-12)


### Miscellaneous Chores

* **deps:** update pnpm to v11.29.1 ([#403](https://github.com/jlapenna/repo-tools/issues/403)) ([099a277](https://github.com/jlapenna/repo-tools/commit/099a277765a76a7ed24155b8c33dfe9c3c1c4bdd))

## [4.26.5](https://github.com/jlapenna/repo-tools/compare/v4.26.4...v4.26.5) (2026-12-11)


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v2.14.0 ([#401](https://github.com/jlapenna/repo-tools/issues/401)) ([be8603b](https://github.com/jlapenna/repo-tools/commit/be8603b1c7a08e73fc50bf75c127f4f02bd85b43))

## [4.26.4](https://github.com/jlapenna/repo-tools/compare/v4.26.3...v4.26.4) (2026-12-09)


### Bug Fixes

* **deps:** update all non-major dependencies ([#399](https://github.com/jlapenna/repo-tools/issues/399)) ([1f22650](https://github.com/jlapenna/repo-tools/commit/1f22650e5f4cec7812b6d901c62cae48ab37e028))

## [4.26.3](https://github.com/jlapenna/repo-tools/compare/v4.26.2...v4.26.3) (2026-12-09)


### Documentation

* **service-repo:** client skills call personal services with pservice ([#397](https://github.com/jlapenna/repo-tools/issues/397)) ([2da638a](https://github.com/jlapenna/repo-tools/commit/2da638ac011655488f3949614572c62a20fac2a2))

## [4.26.2](https://github.com/jlapenna/repo-tools/compare/v4.26.1...v4.26.2) (2026-12-09)


### Bug Fixes

* **service-repo:** paid inference is act; a forwarded call takes the downstream class ([#395](https://github.com/jlapenna/repo-tools/issues/395)) ([5c61b50](https://github.com/jlapenna/repo-tools/commit/5c61b503f9d36ac8c9ea358b5f3f479f948c99a7))

## [4.26.1](https://github.com/jlapenna/repo-tools/compare/v4.26.0...v4.26.1) (2026-12-09)


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v2.13.0 ([#393](https://github.com/jlapenna/repo-tools/issues/393)) ([fbc583b](https://github.com/jlapenna/repo-tools/commit/fbc583b2ccee8ad657b75336c0b9a63e6d5f482d))

## [4.26.0](https://github.com/jlapenna/repo-tools/compare/v4.25.3...v4.26.0) (2026-12-09)


### Features

* **service-repo:** route document with side-effect classes; client skill in the service repo ([#391](https://github.com/jlapenna/repo-tools/issues/391)) ([7c78f29](https://github.com/jlapenna/repo-tools/commit/7c78f29180a089248e79dd6d7bfa97e339319922))

## [4.25.3](https://github.com/jlapenna/repo-tools/compare/v4.25.2...v4.25.3) (2026-12-08)


### Bug Fixes

* **deps:** update all non-major dependencies to v8.75.0 ([#389](https://github.com/jlapenna/repo-tools/issues/389)) ([e2afa71](https://github.com/jlapenna/repo-tools/commit/e2afa71c525622f5e842c5e26688385ee304d6e6))

## [4.25.2](https://github.com/jlapenna/repo-tools/compare/v4.25.1...v4.25.2) (2026-12-08)


### Bug Fixes

* **service-repo:** a running pass is stale only past its own deadline ([#387](https://github.com/jlapenna/repo-tools/issues/387)) ([7474393](https://github.com/jlapenna/repo-tools/commit/74743930cd0c3382c7ee9e4c95ce2d7c7c5dfdd0))

## [4.25.1](https://github.com/jlapenna/repo-tools/compare/v4.25.0...v4.25.1) (2026-12-08)


### Bug Fixes

* **service-repo:** status outcomes for never-run scopes and refused requests ([#385](https://github.com/jlapenna/repo-tools/issues/385)) ([867bb7b](https://github.com/jlapenna/repo-tools/commit/867bb7b3af18719f2c69111f435abd273d08e30f))

## [4.25.0](https://github.com/jlapenna/repo-tools/compare/v4.24.0...v4.25.0) (2026-12-08)


### Features

* **service-repo:** MCP services serve the status route too ([#383](https://github.com/jlapenna/repo-tools/issues/383)) ([99972ac](https://github.com/jlapenna/repo-tools/commit/99972ac3d96eaeb2e8480063e953ab98156ba1bd))

## [4.24.0](https://github.com/jlapenna/repo-tools/compare/v4.23.1...v4.24.0) (2026-12-08)


### Features

* **service-repo:** one status contract for every service ([#381](https://github.com/jlapenna/repo-tools/issues/381)) ([8bb0e1b](https://github.com/jlapenna/repo-tools/commit/8bb0e1b93e1d910a88d3c45e82b422af9ed7ee59))


### Continuous Integration

* check the pull request title only ([#371](https://github.com/jlapenna/repo-tools/issues/371)) ([38ca0c5](https://github.com/jlapenna/repo-tools/commit/38ca0c590fb0dc28d5f265857fa1fb8ce6dcf59c))

## [4.23.1](https://github.com/jlapenna/repo-tools/compare/v4.23.0...v4.23.1) (2026-12-07)


### Bug Fixes

* **sync-primary:** skip a base branch that follows another remote ([#379](https://github.com/jlapenna/repo-tools/issues/379)) ([4739c56](https://github.com/jlapenna/repo-tools/commit/4739c56d294e84f424ad1136ebe0672ddac6eaad))


### Continuous Integration

* remove the repository-owned ruleset root ([#378](https://github.com/jlapenna/repo-tools/issues/378)) ([88d15e6](https://github.com/jlapenna/repo-tools/commit/88d15e6be80a37e07da8290324bd884334c949f2))

## [4.23.0](https://github.com/jlapenna/repo-tools/compare/v4.22.1...v4.23.0) (2026-12-07)


### Features

* **sync-primary:** report the installed release with --version ([#375](https://github.com/jlapenna/repo-tools/issues/375)) ([74c1544](https://github.com/jlapenna/repo-tools/commit/74c1544487ed5f2344d69f5cef84a601068a3764))

## [4.22.1](https://github.com/jlapenna/repo-tools/compare/v4.22.0...v4.22.1) (2026-12-07)


### Bug Fixes

* **sync-primary:** sync only the default branch, finish the undo, keep private files ignored ([#373](https://github.com/jlapenna/repo-tools/issues/373)) ([15ca252](https://github.com/jlapenna/repo-tools/commit/15ca2527f46fe24470d81cea76b52e12cd4db77a))

## [4.22.0](https://github.com/jlapenna/repo-tools/compare/v4.21.5...v4.22.0) (2026-12-07)


### Features

* **sync-primary:** fast-forward a primary checkout with one locking command ([#368](https://github.com/jlapenna/repo-tools/issues/368)) ([7881e64](https://github.com/jlapenna/repo-tools/commit/7881e64e77ac5e662d0748bee60289d7d7e4c3bc))

## [4.21.5](https://github.com/jlapenna/repo-tools/compare/v4.21.4...v4.21.5) (2026-12-07)


### Bug Fixes

* **sweep:** check landing first, allow partial-clone closures, and prune missing worktrees ([#369](https://github.com/jlapenna/repo-tools/issues/369)) ([21c8b98](https://github.com/jlapenna/repo-tools/commit/21c8b98e712b0b3628117b3bcdf1e81ee50068b8))

## [4.21.4](https://github.com/jlapenna/repo-tools/compare/v4.21.3...v4.21.4) (2026-12-07)


### Bug Fixes

* **worktree-hygiene:** set aside only what blocks the primary fast-forward ([#366](https://github.com/jlapenna/repo-tools/issues/366)) ([02fdb80](https://github.com/jlapenna/repo-tools/commit/02fdb80371d2054747b2c7c1891be17557b72942))

## [4.21.3](https://github.com/jlapenna/repo-tools/compare/v4.21.2...v4.21.3) (2026-12-07)


### Bug Fixes

* **worktree-hygiene:** stop the primary sync on an unfinished Git operation ([#364](https://github.com/jlapenna/repo-tools/issues/364)) ([5c7d222](https://github.com/jlapenna/repo-tools/commit/5c7d22281d218cc03d3a07569b126de4f39c7260))

## [4.21.2](https://github.com/jlapenna/repo-tools/compare/v4.21.1...v4.21.2) (2026-12-07)


### Bug Fixes

* **worktree-hygiene:** rename every non-edit on a changed path before the primary-sync stash ([#360](https://github.com/jlapenna/repo-tools/issues/360)) ([87110a2](https://github.com/jlapenna/repo-tools/commit/87110a27d3cad8e8418c69879c086175d72c81e7))

## [4.21.1](https://github.com/jlapenna/repo-tools/compare/v4.21.0...v4.21.1) (2026-12-07)


### Bug Fixes

* **worktree-hygiene:** rename files aside instead of stashing them in primary sync ([#358](https://github.com/jlapenna/repo-tools/issues/358)) ([9eceb6c](https://github.com/jlapenna/repo-tools/commit/9eceb6ccb311071a5f256745ef0ab197dd74e477))

## [4.21.0](https://github.com/jlapenna/repo-tools/compare/v4.20.5...v4.21.0) (2026-12-07)


### Features

* **skills:** add shared open-design skill for worktree-isolated runs ([#356](https://github.com/jlapenna/repo-tools/issues/356)) ([ae3495a](https://github.com/jlapenna/repo-tools/commit/ae3495a2f00dae963ed402764b17339fb5d959f8))

## [4.20.5](https://github.com/jlapenna/repo-tools/compare/v4.20.4...v4.20.5) (2026-12-07)


### Bug Fixes

* **worktree-hygiene:** always fast-forward the primary checkout ([#354](https://github.com/jlapenna/repo-tools/issues/354)) ([dfba8f7](https://github.com/jlapenna/repo-tools/commit/dfba8f75a8f687f141058aa5b20af75a21634969))

## [4.20.4](https://github.com/jlapenna/repo-tools/compare/v4.20.3...v4.20.4) (2026-12-07)


### Continuous Integration

* gate releases with paths-ignore instead of a script ([#352](https://github.com/jlapenna/repo-tools/issues/352)) ([75e0545](https://github.com/jlapenna/repo-tools/commit/75e05451608d19cc4c7052edcba9ba9187d8fd55))
* release only when main differs from the last release in what consumers receive ([#351](https://github.com/jlapenna/repo-tools/issues/351)) ([a5ce543](https://github.com/jlapenna/repo-tools/commit/a5ce54302c36147fd5ce97938bd0754cabaa7829))

## [4.20.3](https://github.com/jlapenna/repo-tools/compare/v4.20.2...v4.20.3) (2026-12-07)


### Miscellaneous Chores

* **deps:** lock file maintenance ([#349](https://github.com/jlapenna/repo-tools/issues/349)) ([46bc2d7](https://github.com/jlapenna/repo-tools/commit/46bc2d70ca7a7b201fd9b6ec4d0d4a77f4eefc62))

## [4.20.2](https://github.com/jlapenna/repo-tools/compare/v4.20.1...v4.20.2) (2026-12-06)


### Code Refactoring

* keep skill evals out of the published plugin ([#347](https://github.com/jlapenna/repo-tools/issues/347)) ([006dfe8](https://github.com/jlapenna/repo-tools/commit/006dfe8ff3e40210664b60206d53a49f2da662c1))

## [4.20.1](https://github.com/jlapenna/repo-tools/compare/v4.20.0...v4.20.1) (2026-12-06)


### Documentation

* note that a BREAKING CHANGE footer also cuts a major release ([#345](https://github.com/jlapenna/repo-tools/issues/345)) ([b78e99a](https://github.com/jlapenna/repo-tools/commit/b78e99af1418c99bf35bc290ee504f5a6560e320))

## [4.20.0](https://github.com/jlapenna/repo-tools/compare/v4.19.0...v4.20.0) (2026-12-06)


### Features

* **skills:** add a pin census workflow and require an automated updater for every version ([#341](https://github.com/jlapenna/repo-tools/issues/341)) ([0345599](https://github.com/jlapenna/repo-tools/commit/03455998789de02a76020c93b108bc0059552fa4))

## [4.19.0](https://github.com/jlapenna/repo-tools/compare/v4.18.0...v4.19.0) (2026-12-06)


### Features

* add an anti-slop sweep to complexity reviews ([#338](https://github.com/jlapenna/repo-tools/issues/338)) ([01f729a](https://github.com/jlapenna/repo-tools/commit/01f729a8d582107445d9a6901469701ba4202d7c))

## [4.18.0](https://github.com/jlapenna/repo-tools/compare/v4.17.6...v4.18.0) (2026-12-05)


### Features

* **skills:** add version-pinning sweep lens and operator approval for new pins ([#336](https://github.com/jlapenna/repo-tools/issues/336)) ([9d8706e](https://github.com/jlapenna/repo-tools/commit/9d8706ea807804a47946dd1c62da7510afab21d7))

## [4.17.6](https://github.com/jlapenna/repo-tools/compare/v4.17.5...v4.17.6) (2026-12-05)


### Bug Fixes

* **renovate:** automerge pin and pinDigest updates ([#334](https://github.com/jlapenna/repo-tools/issues/334)) ([803140a](https://github.com/jlapenna/repo-tools/commit/803140a9251af4b062702bf6794a124bcf1fe564))

## [4.17.5](https://github.com/jlapenna/repo-tools/compare/v4.17.4...v4.17.5) (2026-12-05)


### Bug Fixes

* **autonomous-work:** write designs as repo docs, not issue posts ([#332](https://github.com/jlapenna/repo-tools/issues/332)) ([894f516](https://github.com/jlapenna/repo-tools/commit/894f516f894c1824a02c0e26f08534864d0bd19b))

## [4.17.4](https://github.com/jlapenna/repo-tools/compare/v4.17.3...v4.17.4) (2026-12-05)


### Bug Fixes

* **deps:** update all non-major dependencies to v24.1.1 ([#330](https://github.com/jlapenna/repo-tools/issues/330)) ([374455b](https://github.com/jlapenna/repo-tools/commit/374455b29b3ae4d31b586da168a9d2448a980b71))
* **service-repo:** clients call the HTTPS API, never SSH ([#328](https://github.com/jlapenna/repo-tools/issues/328)) ([4e329ae](https://github.com/jlapenna/repo-tools/commit/4e329aeba06414b219c01a8bce7ba9ba12c11b95))

## [4.17.3](https://github.com/jlapenna/repo-tools/compare/v4.17.2...v4.17.3) (2026-12-04)


### Bug Fixes

* **renovate:** isolate Copier update branches by version ([#325](https://github.com/jlapenna/repo-tools/issues/325)) ([8a1a983](https://github.com/jlapenna/repo-tools/commit/8a1a98305c3cdd534354d8bd9498a9560affe926))

## [4.17.2](https://github.com/jlapenna/repo-tools/compare/v4.17.1...v4.17.2) (2026-12-04)


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v2.12.1 ([#322](https://github.com/jlapenna/repo-tools/issues/322)) ([9c0865d](https://github.com/jlapenna/repo-tools/commit/9c0865d589c3f80a9f65d21b353716f27a2f0ec1))

## [4.17.1](https://github.com/jlapenna/repo-tools/compare/v4.17.0...v4.17.1) (2026-12-04)


### Bug Fixes

* **watch-prs:** classify PRs with repo-pr-status ([#320](https://github.com/jlapenna/repo-tools/issues/320)) ([2e33f06](https://github.com/jlapenna/repo-tools/commit/2e33f06fae394be9255891d5e679ec97356e1e29))
