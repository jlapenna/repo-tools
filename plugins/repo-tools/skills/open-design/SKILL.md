---
name: open-design
description: Run OpenDesign safely in isolated git worktrees via its local daemon HTTP API or MCP server, including registering temporary scratch projects with POST /api/import/folder, starting and monitoring runs with POST /api/runs, visually verifying rendered HTML artifacts, and cleaning up temporary projects. Use whenever a task creates, edits, or iterates on an OpenDesign project, design system, specimen, or HTML mockup in any repository, asks whether OpenDesign supports worktrees, or troubleshoots OpenDesign daemon/API/MCP runs. Repository-specific tokens, brand rules, and app bindings stay in each repository's own design docs or local skill.
---

# OpenDesign

Run OpenDesign against repository design systems (`design/<project>/`) without
mutating shared primary checkouts or colliding with interactive user sessions.

## Core Rules

1. **Do not bypass OpenDesign.** When iterating on an OpenDesign-owned design
   system, specimen, or mockup, drive OpenDesign rather than hand-editing its
   mockups around it, unless the user explicitly asks for a manual or code-only
   edit. A failed run, an unstable daemon or a small change is not such a
   request, so do not offer a hand edit as the fallback.
2. **Design systems live as projects.** Repositories keep their design systems
   as OpenDesign **projects** under `design/` so files stay in git, not as
   registered `od://design-systems/...` entries. Always pass `project`
   explicitly on MCP calls; the active-project fallback expires after ~5
   minutes.
3. **Reading committed files needs no daemon.** Read `DESIGN.md`, token CSS,
   and specimens directly from your checkout or worktree. Use OpenDesign when
   you need uncommitted WIP or want OpenDesign to make design changes.
4. **Never mutate a shared primary checkout.** Agents must run OpenDesign
   against a linked git worktree via a temporary imported project (below), never
   by editing the primary checkout's `design/` directory or repointing a shared
   project's working directory.
5. **Visually verify outputs.** Render generated HTML specimens or mockups in
   headless Chromium (e.g., Playwright) and inspect the resulting PNG
   screenshots before opening a PR. HTTP 200 or raw HTML checks do not prove
   visual quality.

## Worktree-Isolated Runs (Preferred for Agents)

OpenDesign does not manage git worktrees natively, but its local daemon
(`http://127.0.0.1:7456` by default; check `GET /api/health`) can target any
linked git worktree by importing that worktree's design directory as a
temporary scratch project:

1. **Create a linked worktree** off `origin/main` following `worktree-hygiene`.
2. **Import the worktree's design directory** into OpenDesign:

   ```bash
   curl -sS -X POST http://127.0.0.1:7456/api/import/folder \
     -H 'content-type: application/json' \
     -d '{
       "baseDir": "/abs/path/to/<worktree>/design/<project>",
       "name": "<project>-<short-slug>",
       "orchestratorWorkspace": {
         "kind": "scratch",
         "sourceRef": "<branch-name>",
         "writeback": "external"
       }
     }'
   ```

   Record the returned `project.id`.
   - A 403 about the desktop import token or a 503 `DESKTOP_AUTH_PENDING` means
     the desktop app gates this daemon. Use a headless daemon or ask the user to
     import the folder in the app; do not work around the token.
   - **Never** call `POST /api/projects/:id/working-dir` on an existing shared
     project — that repoints the shared project away from the primary checkout
     for everyone else.

3. **Start the run** against that temporary `projectId`:
   - **Direct HTTP (`POST /api/runs`):**

     ```bash
     curl -sS -X POST http://127.0.0.1:7456/api/runs \
       -H 'content-type: application/json' \
       -d '{
         "projectId": "<temporary-project-id>",
         "agentId": "claude",
         "model": "default",
         "message": "<clear design instructions>",
         "clientRequestId": "<uuid>"
       }'
     ```

     Use `message` and `agentId` (`"claude"` or `"codex"`, matching the
     configured runtime on the host). Do **not** send `prompt` or `userPrompt`
     to `POST /api/runs` — the HTTP contract (`McpRunCreateRequest`) ignores
     them and falls back to a placeholder prompt. Generate `clientRequestId`
     once and reuse it verbatim on retries.
   - **MCP (`start_run`):** If the OpenDesign MCP server is connected, call
     `start_run(project: "<temporary-project-id>", ...)` with a stable
     `requestId`.

4. **Wait for terminal status** via `GET /api/runs/<runId>` (or MCP `get_run`).
   - Runs can take several minutes; unchanged files do not mean a run is stuck.
   - Never cancel a run you did not start.
   - If a run terminates with `DAEMON_RESTARTED` / `cancelOrigin: "daemon_shutdown"`,
     report the daemon instability and check `GET /api/health` rather than
     bypassing OpenDesign.
   - If a run fails at once with `AGENT_AUTH_REQUIRED`, read the `error` event
     in the run's `eventsLogPath` before concluding the CLI's login expired.
     When it says an endpoint variable is set (for example
     `ANTHROPIC_BASE_URL is set for this Claude Code process`), the run went to
     a custom endpoint instead of the CLI's own login and that endpoint
     refused it; signing in again does not help. Before changing anything,
     establish which source supplied the endpoint for this run. Read names
     only and never print values: these sources can hold keys. Each source
     overrides the ones before it:
     1. the daemon's own environment;
     2. the variables saved for the runtime under `agentCliEnv` in
        `GET /api/app-config`;
     3. for `claude`, a route for the run's model in the model routes file
        (by default `~/.config/mms/model-routes.json`), which supplies its own
        endpoint and key.

     Change only the source that applied and leave the others as they are:
     - A model route applied: its endpoint or key is wrong. The routes file
       owns the fix; saved settings are not the cause.
     - The endpoint is saved in `agentCliEnv` with a key beside it: the
       endpoint rejected that key. Fix or replace the key; do not remove the
       entry.
     - The endpoint is saved in `agentCliEnv` with no key, and the runtime is
       meant to use the CLI's own login: remove only the endpoint variable
       with `PUT /api/app-config`, sending `agentCliEnv` as read minus that
       variable. Keep the runtime's other variables (a profile directory or
       binary path selects which login it uses) and drop the runtime's entry,
       with its `agentCliEnvIntent` entry, only when nothing else is left in
       it. Each key is replaced whole, so send the other runtimes' entries
       back unchanged. The daemon reads settings for each run, so no restart
       is needed.
     - Neither applies: the daemon inherited the endpoint from its own
       environment. Report it to whoever owns the daemon's service
       configuration.
   - Re-read changed files and verify any critique findings against the actual
     source or screenshots before passing them on (long runs can compact
     context and misdescribe earlier screenshots).

5. **Visually verify** rendered HTML artifacts via headless browser screenshots
   and inspect the images directly.

6. **Delete the temporary OpenDesign project** once files are verified:

   ```bash
   curl -sS -X DELETE http://127.0.0.1:7456/api/projects/<temporary-project-id>
   ```

7. **Deliver through the normal git flow:** commit, push, and open a PR from
   the linked worktree per `land-pr`, then remove the worktree per
   `worktree-hygiene`.

## Working Alongside a Human's Primary-Checkout Project

When the user explicitly asks to inspect or harvest uncommitted work from a
shared primary-checkout OpenDesign project:

- Check `list_projects()` for an in-flight run before touching anything; two
  runs in the same project collide.
- Never `write_file`, `delete_file`, `git checkout`, `git reset`, or `git clean`
  the primary checkout's `design/` directory — uncommitted files there are the
  user's active design work.
- To land primary-checkout design changes, copy them into a fresh linked
  worktree and open a PR from the worktree, leaving the primary checkout intact.
- The primary checkout still fast-forwards while those files are there.
  `repo-sync-primary` (see `worktree-hygiene`) never overwrites or moves a
  draft, including one an incoming commit also changes, typically when the
  design PR itself lands. That draft stays as it is and shows in
  `git status` as a modification against the new HEAD, or as clean when it
  matches what landed.

## Repository Boundary

This skill owns generic OpenDesign operation (worktree isolation, daemon HTTP
API, MCP pitfalls, visual verification, and cleanup). Each consumer repository
keeps its own project map (`design/<brand>/`), `DESIGN.md`, token files,
app-binding rules, and brand voice in its own docs or repo-local skill and
references `open-design` for running OpenDesign.
