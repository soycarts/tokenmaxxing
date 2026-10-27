# Automatic leaderboard uploads

Automatic uploads require a CLI release that supports `schedule install --push`. Until that release is published, use a trusted checkout containing the update. Check `npx tokenmaxxing-cli@latest schedule --help` before using the published package.

First, run `npx tokenmaxxing-cli@latest init` to inspect your local report. Choose how much timing detail to share with `npx tokenmaxxing-cli@latest granularity set hour|day|week` (hourly is the default). Run `npx tokenmaxxing-cli@latest link`, open its URL, and approve the device in your account. Linking alone does not upload usage.

If you use several Claude Code config directories, inspect the saved roots with `tokenmaxxing sources list` and add each distinct config root with `tokenmaxxing sources add claude /path/to/root`. Each root must contain `projects/`; the command skips aliases to a directory already configured. Run `tokenmaxxing sync` to include their logs. Totals combine all Claude roots under one source and do not show which account produced a row. These commands stay local and do not trigger an upload. The next upload resends historical rows from all configured roots using ordinary row upserts. If you already have a schedule, reinstall it with the current CLI before its next run so the saved runtime knows to wait for a completed sync. The `sources` command is part of the pending CLI update described above.

To upload once, run `npx tokenmaxxing-cli@latest push`. To keep the linked device current, run `npx tokenmaxxing-cli@latest schedule install --push`. This explicit opt-in installs a local launchd agent on macOS or cron entry on Linux that syncs and uploads every 30 minutes by default. Choose `--interval 1h`, `1d` or `1w` for an hourly, daily or weekly job. For example, `npx tokenmaxxing-cli@latest schedule install --push --interval 1w` runs each Monday at midnight in your local time. Daily runs at local midnight; hourly runs on the hour. The computer must be running, and the macOS user must be logged in. On macOS, launchd can coalesce a missed sleep event on wake; Linux cron skips missed events. A missed login has no guaranteed catch-up run. After a missed run or failure, wait for the next scheduled time or run `sync` and `push` manually. The site cannot read your local logs. Review the schedule details before confirming. `schedule status` shows whether it is installed, its cadence, and whether upload mode is on; `schedule uninstall` stops it. Revoking the device on [your account page](https://tokenmaxxing.fyi/me) rejects future pushes even if a local job remains installed.

The ordinary `schedule install` and `hook install` commands only refresh local totals. They never upload. All upload modes send only rounded timestamps, source and model names, token and request counts, and a random device ID. Prompts, code, paths, project names and tool credentials are never uploaded. Schedule interval and upload granularity are separate choices: a weekly job with the default hourly granularity still sends hourly rows for that week. Set daily or weekly granularity if you want to hide which hours you worked. Your public profile and leaderboard appearance are controlled separately on the account page.

If the published CLI does not yet support `--push`, a trusted source checkout can run the new command after building it:

```sh
npm run build --workspace=tokenmaxxing-cli
node packages/cli/dist/cli.js schedule install --push --interval 1w
node packages/cli/dist/cli.js schedule status
```

Use this only from the repository root after reviewing the checkout. The installed job captures a local CLI runtime so later runs do not fetch packages unattended. If you change your linked device or upload granularity, review and reinstall the push schedule so its approval matches the new settings.
