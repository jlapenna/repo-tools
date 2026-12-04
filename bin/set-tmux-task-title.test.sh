#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script="$ROOT/plugins/repo-tools/scripts/repo-set-tmux-task-title.mjs"
tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

mock_tmux="$tmpdir/tmux"
calls="$tmpdir/calls"
cat >"$mock_tmux" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$TMUX_TEST_CALLS"
if [ "$1" = display-message ]; then
  printf '%s' "${TMUX_TEST_CURRENT:-}"
fi
EOF
chmod +x "$mock_tmux"

TMUX=socket TMUX_PANE=%42 TMUX_BIN="$mock_tmux" TMUX_TEST_CALLS="$calls" \
  "$script" <<'EOF'
{"prompt":"  1234 Fix   flaky\n title assignment  "}
EOF

grep -Fx 'display-message -p -t %42 #{@user_title}' "$calls"
grep -Fx 'set-window-option -t %42 @user_title 1234 Fix flaky title assignment' "$calls"
grep -Fx 'set-window-option -t %42 automatic-rename on' "$calls"
grep -Fx 'refresh-client -S' "$calls"

: >"$calls"
TMUX=socket TMUX_PANE=%42 TMUX_BIN="$mock_tmux" TMUX_TEST_CALLS="$calls" \
  "$script" <<'EOF'
{"prompt":"Please fix #2468: title helper formatting"}
EOF

grep -Fx 'set-window-option -t %42 @user_title 2468 title helper formatting' "$calls"

: >"$calls"
TMUX=socket TMUX_PANE=%42 TMUX_BIN="$mock_tmux" TMUX_TEST_CALLS="$calls" TMUX_TEST_CURRENT='existing task' \
  "$script" <<'EOF'
{"prompt":"This must not replace the pinned title"}
EOF

test "$(wc -l <"$calls")" -eq 1
grep -Fx 'display-message -p -t %42 #{@user_title}' "$calls"

: >"$calls"
manual_output=$(TMUX=socket TMUX_PANE=%42 TMUX_BIN="$mock_tmux" TMUX_TEST_CALLS="$calls" TMUX_TEST_CURRENT='existing task' \
  "$script" --force 'manual pinned title')

test "$manual_output" = 'set @user_title for pane %42: manual pinned title'
grep -Fx 'set-window-option -t %42 @user_title manual pinned title' "$calls"
grep -Fx 'set-window-option -t %42 automatic-rename on' "$calls"
grep -Fx 'refresh-client -S' "$calls"
! grep -Fq 'display-message' "$calls" || { echo 'unexpected match: grep -Fq '\''display-message'\'' "$calls"' >&2; exit 1; }

if TMUX=socket TMUX_PANE=%42 TMUX_BIN="$mock_tmux" TMUX_TEST_CALLS="$calls" \
  "$script" --force '' >"$tmpdir/stdout" 2>"$tmpdir/stderr"; then
  echo 'empty forced title unexpectedly succeeded' >&2
  exit 1
fi
grep -Fx 'usage: repo-set-tmux-task-title [--force <title>]' "$tmpdir/stderr"
