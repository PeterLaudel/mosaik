---
name: start-runners
description: Start the self-hosted GitHub Actions runners on this Mac (mosaik, mosaik-ui) and re-register them if GitHub has deleted their registration. Use when the user asks to start, restart, check or fix their GitHub runners, or when CI jobs sit in "Waiting for a runner".
---

# Start the GitHub runners

The runners are installed as launchd agents in `~/Library/LaunchAgents/actions.runner.*.plist`.
Each plist's `WorkingDirectory` is the runner folder, and logs go to
`~/Library/Logs/<label>/stdout.log`. The script below finds them all, so new runners are picked up
without editing this skill.

## Steps

1. Start the runners and report how each one did:

   ```bash
   .claude/skills/start-runners/scripts/start-runners.sh
   ```

   Pass part of a label to limit it to one runner, e.g. `... start-runners.sh mosaik-ui`.
   `--status` only reports whether each runner is running and shows its last log lines.

2. Read the verdict per runner:
   - **listening for jobs**: done.
   - **still connecting**: run again with `--status` after a few seconds.
   - **GitHub deleted this runner's registration**: GitHub removes runners that have been
     offline for a while (about 14 days). Go to step 3.
   - **failed to start**: show the user the log lines the script printed.

3. Re-register runners GitHub deleted:

   ```bash
   .claude/skills/start-runners/scripts/start-runners.sh --reregister
   ```

   This needs the GitHub CLI signed in with admin access to the repos (`gh auth status`). If it is
   not, ask the user to run `gh auth login` themselves; never ask for or handle a token in chat.
   The script gets a registration token from `gh`, stops the service, moves the old
   `.runner`/`.credentials*` files into a `.config-backup-<timestamp>` folder in the runner
   directory, runs `config.sh --unattended --replace` with the same URL and name, and starts it.

4. Tell the user which runners are listening and which still need attention.

## Notes

- The script exits non-zero when any runner is not running, so the result is easy to check.
- Workflows here use `runs-on: self-hosted`; any of the default labels the runner registers with
  (`self-hosted`, `macOS`, `ARM64`) match.
