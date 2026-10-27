import type { Metadata } from "next";
import Link from "next/link";
import { CopyBox } from "@/components/copy-box";
import { Code, PageShell, Section } from "@/components/prose";
import { INSTALL_COMMAND, ONBOARDING_PROMPT } from "@/lib/copy";
import { AUTO_PUSH_COMMAND, GRANULARITY_COMMAND, GRANULARITY_TEXT, SCHEDULE_STATUS_COMMAND, SCHEDULE_UNINSTALL_COMMAND, UPLOADED, WEEKLY_PUSH_COMMAND } from "@/lib/setup-content";

export const metadata: Metadata = { title: "Setup" };

export default function SetupPage() {
  return (
    <PageShell
      title="Set up tokenmaxxing"
      lede="One command reads your local agent logs and prints a report. Uploads start only when you push or explicitly enable automatic uploads after linking."
    >
      <Section title="The quick way" id="prompt">
        <p>Paste this into your coding agent. It runs the tracker, shows you the report, and asks before publishing anything.</p>
        <CopyBox text={ONBOARDING_PROMPT} label="onboarding prompt" title="Paste into your coding agent" />
      </Section>

      <Section title="Or run it yourself" id="manual">
        <p>Node 20 or newer. No global install, no dependencies.</p>
        <CopyBox text={INSTALL_COMMAND} label="install command" compact />
        <p>
          <Code>init</Code> detects Claude Code, Codex and Gemini CLI logs, parses them into hourly totals in{" "}
          <Code>~/.tokenmaxxing/</Code>, and prints the report. Set your plan for an ROI line with{" "}
          <Code>npx tokenmaxxing-cli plan set claude max-20x</Code>.
        </p>
        <p>
          To publish, run <Code>npx tokenmaxxing-cli link</Code>, open the URL it prints, sign in with GitHub and confirm the
          code. Then <Code>npx tokenmaxxing-cli push</Code> uploads your totals, printing the row count and date range first.
        </p>
      </Section>

      <Section title="What gets uploaded" id="uploaded">
        <p>
          A manual <Code>push</Code> or an automatic upload you explicitly enable sends only rows like these. Never prompts,
          responses, file paths, project names, git branches or credentials. The tracker never reads credential files.
        </p>
      </Section>
      <div className="sticker mt-6 max-w-4xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="hidden bg-band text-left text-on-band sm:table-header-group">
            <tr>
              <th scope="col" className="display px-4 py-3 text-sm font-normal tracking-[0.05em]">Field</th>
              <th scope="col" className="display px-4 py-3 text-sm font-normal tracking-[0.05em]">Example</th>
              <th scope="col" className="display px-4 py-3 text-sm font-normal tracking-[0.05em]">What it is</th>
            </tr>
          </thead>
          <tbody>
            {UPLOADED.map(([field, example, what]) => (
              <tr key={field} className="grid gap-1 border-t-2 border-line px-4 py-3.5 first:border-t-0 sm:table-row sm:px-0 sm:py-0">
                <td className="font-mono text-[0.8rem] font-semibold text-ink sm:px-4 sm:py-3">{field}</td>
                <td className="num font-mono text-[0.78rem] text-ink-2 sm:px-4 sm:py-3">{example}</td>
                <td className="text-ink-2 sm:px-4 sm:py-3">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Section title="Hourly, daily or weekly" id="granularity">
        <p>{GRANULARITY_TEXT}</p>
        <CopyBox text={GRANULARITY_COMMAND} label="granularity command" compact />
      </Section>

      <Section title="Keep totals fresh" id="hooks">
        <p>
          By default the tracker runs only when you run it. <Code>npx tokenmaxxing-cli hook install</Code> adds a Claude Code
          Stop hook and a Codex notify hook that run local <Code>sync</Code>. It shows the changes before writing and keeps a
          backup. <Code>npx tokenmaxxing-cli schedule install</Code> runs local <Code>sync</Code> through launchd or cron.
          It defaults to every 30 minutes; add <Code>--interval 1h</Code>, <Code>1d</Code> or <Code>1w</Code> to run less often.
          Neither option uploads usage.
        </p>
        <p>
          To update your linked account automatically, first run <Code>npx tokenmaxxing-cli link</Code>, then explicitly opt in
          with <Code>{AUTO_PUSH_COMMAND}</Code>. It syncs and uploads every 30 minutes by default. For a weekly job, use{" "}
          <Code>{WEEKLY_PUSH_COMMAND}</Code>; it runs Monday at midnight in your local time. The interval controls when the
          job runs. Your separate granularity choice above controls whether each upload contains hourly, daily or weekly
          totals. Check the installed cadence and mode with <Code>{SCHEDULE_STATUS_COMMAND}</Code>; stop it with{" "}
          <Code>{SCHEDULE_UNINSTALL_COMMAND}</Code>. You can also revoke the device on your{" "}
          <Link href="/me" className="font-semibold text-ink underline">account page</Link> to reject future uploads.
        </p>
      </Section>

      <Section title="Uninstall" id="uninstall">
        <ol className="list-decimal space-y-2 pl-5 marker:font-bold marker:text-ink">
          <li>
            <Code>npx tokenmaxxing-cli hook uninstall</Code> and <Code>{SCHEDULE_UNINSTALL_COMMAND}</Code>, if you
            installed either.
          </li>
          <li>
            Delete the local data: <Code>rm -rf ~/.tokenmaxxing</Code>.
          </li>
          <li>
            If you linked a device, revoke it on your <Link href="/me" className="font-semibold text-ink underline">account page</Link> and
            make your profile private.
          </li>
        </ol>
      </Section>
    </PageShell>
  );
}
