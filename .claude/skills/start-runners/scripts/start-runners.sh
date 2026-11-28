#!/usr/bin/env bash
# Start (and optionally re-register) the self-hosted GitHub Actions runners
# installed as launchd agents on this Mac.
#
# Usage:
#   start-runners.sh                 start every runner, report status
#   start-runners.sh --status        report status only
#   start-runners.sh --reregister    re-register runners GitHub has deleted, then start
#   start-runners.sh [flags] NAME..  limit to runners whose label contains NAME
#                                    (e.g. "mosaik-ui", "PeterLaudel-mosaik.Mac")
set -uo pipefail

AGENTS_DIR="$HOME/Library/LaunchAgents"
DOMAIN="gui/$(id -u)"
MODE=start
FILTERS=()

for arg in "$@"; do
  case "$arg" in
    --status) MODE=status ;;
    --reregister) MODE=reregister ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) FILTERS+=("$arg") ;;
  esac
done

matches_filter() {
  local label="$1"
  if [ ${#FILTERS[@]} -eq 0 ]; then return 0; fi
  for f in "${FILTERS[@]}"; do
    case "$label" in *"$f"*) return 0 ;; esac
  done
  return 1
}

is_running() {
  local label="$1"
  launchctl print "$DOMAIN/$label" 2>/dev/null | grep -q 'state = running'
}

log_file() {
  echo "$HOME/Library/Logs/$1/stdout.log"
}

log_lines() {
  local file
  file="$(log_file "$1")"
  if [ -f "$file" ]; then wc -l < "$file" | tr -d ' '; else echo 0; fi
}

# Print the runner's log output written after line $2.
new_log() {
  local file
  file="$(log_file "$1")"
  if [ -f "$file" ]; then tail -n +"$(( $2 + 1 ))" "$file"; fi
}

start_runner() {
  local label="$1" plist="$2"
  if launchctl print "$DOMAIN/$label" >/dev/null 2>&1; then
    launchctl kickstart "$DOMAIN/$label"
  else
    launchctl bootstrap "$DOMAIN" "$plist"
  fi
}

stop_runner() {
  local label="$1"
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
}

# Wait up to 30s for the runner to connect; print a one-word verdict.
wait_for_runner() {
  local label="$1" before="$2" out
  for _ in $(seq 1 30); do
    sleep 1
    out="$(new_log "$label" "$before")"
    if grep -q 'Listening for Jobs' <<<"$out"; then echo listening; return; fi
    if grep -q 'registration has been deleted\|please re-configure' <<<"$out"; then echo deregistered; return; fi
    if grep -q 'exited with error\|no retry needed' <<<"$out"; then echo failed; return; fi
  done
  if is_running "$label"; then echo running; else echo stopped; fi
}

reregister_runner() {
  local label="$1" plist="$2" dir="$3"
  local url slug name token backup
  url="$(plutil -extract gitHubUrl raw -o - "$dir/.runner" 2>/dev/null)"
  name="$(plutil -extract agentName raw -o - "$dir/.runner" 2>/dev/null)"
  slug="${url#https://github.com/}"
  if [ -z "$url" ] || [ -z "$name" ]; then
    echo "  cannot read gitHubUrl/agentName from $dir/.runner"; return 1
  fi

  if ! gh auth status >/dev/null 2>&1; then
    echo "  gh is not signed in; run 'gh auth login' first"; return 1
  fi
  token="$(gh api -X POST "repos/$slug/actions/runners/registration-token" --jq .token)" || {
    echo "  could not get a registration token for $slug"; return 1
  }

  stop_runner "$label"
  backup="$dir/.config-backup-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$backup"
  for f in .runner .runner_migrated .credentials .credentials_rsaparams; do
    if [ -e "$dir/$f" ]; then mv "$dir/$f" "$backup/"; fi
  done
  echo "  old config moved to $backup"

  ( cd "$dir" && ./config.sh --unattended --replace --url "$url" --token "$token" --name "$name" ) || {
    echo "  config.sh failed; restore the files from $backup if needed"; return 1
  }
}

shopt -s nullglob
plists=("$AGENTS_DIR"/actions.runner.*.plist)
if [ ${#plists[@]} -eq 0 ]; then
  echo "No runner launch agents found in $AGENTS_DIR"; exit 1
fi

problems=0
for plist in "${plists[@]}"; do
  label="$(basename "$plist" .plist)"
  matches_filter "$label" || continue
  dir="$(plutil -extract WorkingDirectory raw -o - "$plist")"
  echo "== $label ($dir)"

  if [ "$MODE" = status ]; then
    if is_running "$label"; then echo "  running"; else echo "  not running"; problems=1; fi
    echo "  last log lines:"
    tail -n 3 "$(log_file "$label")" 2>/dev/null | sed 's/^/    /'
    continue
  fi

  if is_running "$label" && [ "$MODE" = start ]; then
    echo "  already running"; continue
  fi

  if [ "$MODE" = reregister ]; then
    reregister_runner "$label" "$plist" "$dir" || { problems=1; continue; }
  fi

  before="$(log_lines "$label")"
  start_runner "$label" "$plist"
  verdict="$(wait_for_runner "$label" "$before")"
  case "$verdict" in
    listening) echo "  started, listening for jobs" ;;
    running) echo "  started (still connecting, check again with --status)" ;;
    deregistered) echo "  GitHub deleted this runner's registration; run again with --reregister"; problems=1 ;;
    *) echo "  failed to start; recent log:"; new_log "$label" "$before" | tail -n 5 | sed 's/^/    /'; problems=1 ;;
  esac
done

exit "$problems"
