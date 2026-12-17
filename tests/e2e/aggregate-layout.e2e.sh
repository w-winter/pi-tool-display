#!/usr/bin/env bash
# End-to-end check of the aggregate tool call layout in Pi's fullscreen TUI.
#
# Runs the installed `pi` in tmux with only pi-tool-display and a scripted model (faux-run.ts),
# in a scratch agent directory and workspace. Saves each captured screen to the output directory
# (first argument, or a new temp directory) and fails on the first check that does not hold.
# Requires: pi, tmux.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
EXTENSION="$(cd "$HERE/../.." && pwd)"
OUT="${1:-$(mktemp -d -t ptd-aggregate-e2e)}"
WORK="$(mktemp -d -t ptd-aggregate-work)"
AGENT="$WORK/agent"
REPO="$WORK/repo"
TMUX_SESSION="ptd-aggregate-e2e-$$"
mkdir -p "$OUT" "$AGENT/extensions/pi-tool-display" "$REPO" "$WORK/sessions"

cleanup() {
	tmux kill-session -t "$TMUX_SESSION" 2>/dev/null || true
	rm -rf "$WORK"
}
trap cleanup EXIT

printf '{ "tuiMode": "fullscreen", "quietStartup": true }\n' > "$AGENT/settings.json"
printf 'Release checklist\n' > "$REPO/notes.md"
printf 'Ship v1\n' > "$REPO/todo.md"
printf 'Draft plan\n' > "$REPO/plan.md"

# Arguments: aggregateFoldMessages, then any extra JSON members (aggregateShowDiffs is left at its default otherwise).
write_config() {
	# Preview modes make hidden rows detectable: their output would otherwise appear on screen.
	printf '{ "toolCallLayout": "aggregate", "aggregateFoldMessages": %s, "readOutputMode": "preview", "bashOutputMode": "preview"%s }\n' "$1" "${2:-}" \
		> "$AGENT/extensions/pi-tool-display/config.json"
}

start_pi() {
	tmux new-session -d -s "$TMUX_SESSION" -x 140 -y 45 -c "$REPO" \
		env PI_CODING_AGENT_DIR="$AGENT" pi -ne -e "$EXTENSION" -e "$HERE/faux-run.ts" \
		--provider faux --model faux-1 --session-dir "$WORK/sessions" "$@"
}

screen() { tmux capture-pane -p -t "$TMUX_SESSION"; }

# Wait up to 20 s for a pattern (extended regex) to appear, then save the screen as $OUT/<name>.txt.
capture_when() {
	local pattern="$1" name="$2"
	for _ in $(seq 1 100); do
		if screen | grep -Eq -- "$pattern"; then
			screen > "$OUT/$name.txt"
			return 0
		fi
		sleep 0.2
	done
	screen > "$OUT/$name.txt"
	echo "FAIL: timed out waiting for /$pattern/ (screen saved to $OUT/$name.txt)" >&2
	exit 1
}

expect() {
	local name="$1" pattern="$2"
	grep -Eq -- "$pattern" "$OUT/$name.txt" || { echo "FAIL [$name]: expected /$pattern/" >&2; exit 1; }
}

reject() {
	local name="$1" pattern="$2"
	if grep -Eq -- "$pattern" "$OUT/$name.txt"; then echo "FAIL [$name]: unexpected /$pattern/" >&2; exit 1; fi
}

# 1. Live run: one ledger at the latest call, showing the running bash call and its elapsed time ticking.
# The edit made inside the finished cell already shows its diff.
write_config false
start_pi "Check the workspace"
capture_when '↳ bash sleep 3; echo slept · 2s' live
expect live '● Tools \(3 calls · 1 turn\) · exec ×1 · read ×1 · bash ×1'
expect live 'Checking the workspace first\.'
expect live 'Final plan'
reject live 'Release checklist'

# 2. Settled run: counts, failure, and receipt; in-between messages and both diffs stay visible.
capture_when 'All done after two tool turns\.' settled
capture_when '✓ Tools' settled
expect settled '✓ Tools \(6 calls · 2 turns\) · exec ×1 · read ×2 · bash ×2 · edit ×1 · 1 failed'
expect settled 'Ship v2'
expect settled 'took [0-9]+s · tok ↑[0-9.]+k? ↓[0-9.]+k? · cache read [0-9.]+k? · at [0-9]{4}-[0-9]{2}-[0-9]{2} '
expect settled 'Now listing files\.'
reject settled 'sleep 3|notes\.md|slept|Release checklist'
[ "$(grep -c 'Tools (' "$OUT/settled.txt")" -eq 1 ] || { echo "FAIL [settled]: expected exactly one ledger" >&2; exit 1; }
line_of() { grep -n -m 1 -- "$2" "$OUT/$1.txt" | cut -d: -f1; }
[ "$(line_of settled 'Checking the workspace first.')" -lt "$(line_of settled 'Final plan')" ] &&
	[ "$(line_of settled 'Final plan')" -lt "$(line_of settled 'Now listing files.')" ] &&
	[ "$(line_of settled 'Now listing files.')" -lt "$(line_of settled 'Ship v2')" ] &&
	[ "$(line_of settled 'Ship v2')" -lt "$(line_of settled '✓ Tools')" ] &&
	[ "$(line_of settled '✓ Tools')" -lt "$(line_of settled 'All done after')" ] ||
	{ echo "FAIL [settled]: expected each message, then its diff, then the ledger, then the final answer" >&2; exit 1; }

# 3. Switching layout in /tool-display applies to the existing transcript without /reload.
toggle_layout() {
	# The trailing space closes command autocomplete so Enter submits.
	tmux send-keys -t "$TMUX_SESSION" -l "/tool-display "
	tmux send-keys -t "$TMUX_SESSION" Enter
	capture_when 'Preset profile' "$1-settings"
	# Space cycles the selected value in the settings search, so search with one word.
	tmux send-keys -t "$TMUX_SESSION" -l "ledger"
	sleep 0.3
	tmux send-keys -t "$TMUX_SESSION" Enter
	sleep 0.3
	tmux send-keys -t "$TMUX_SESSION" Escape
}
toggle_layout individual
capture_when '\$ sleep 3; echo slept' individual
reject individual 'Tools \('
toggle_layout aggregate
capture_when '✓ Tools' reaggregated
reject reaggregated 'sleep 3|Release checklist'

# 4. Ctrl+O shows every call in full, as the individual layout does; the ledger disappears.
tmux send-keys -t "$TMUX_SESSION" C-o
capture_when 'sleep 3; echo slept' expanded
expect expanded 'END_OF_COMMAND'
expect expanded 'notes\.md'
expect expanded 'Release checklist'
expect expanded 'missing\.md'
reject expanded 'Tools \('
tmux kill-session -t "$TMUX_SESSION"

# 5. Resumed session with folding on and diffs off: the ledger is rebuilt from history, and the
# in-between messages and the diff are hidden.
SESSION_FILE="$(find "$WORK/sessions" -name '*.jsonl' | head -n 1)"
write_config true ', "aggregateShowDiffs": false'
start_pi --session "$SESSION_FILE"
capture_when '✓ Tools' resumed
expect resumed '✓ Tools \(6 calls · 2 turns\) · exec ×1 · read ×2 · bash ×2 · edit ×1 · 1 failed'
expect resumed 'All done after two tool turns\.'
reject resumed 'Checking the workspace first\.|Now listing files\.|Ship v2|Final plan'
tmux kill-session -t "$TMUX_SESSION"

# 6. Resumed session with diffs on: the top-level edit's diff returns, but the cell's edit has no
# diff in the saved session, so nothing is drawn for it.
write_config false
start_pi --session "$SESSION_FILE"
capture_when '✓ Tools' resumed-diffs
expect resumed-diffs 'Ship v2'
reject resumed-diffs 'Final plan|plan\.md'

echo "PASS: aggregate layout end-to-end check. Screens saved in $OUT"
