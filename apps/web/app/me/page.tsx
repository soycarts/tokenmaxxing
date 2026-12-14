import type { Metadata } from "next";
import Link from "next/link";
import { Flash, first } from "@/components/flash";
import { buttonClass, dangerButtonClass, inputClass, primaryButtonClass } from "@/components/form";
import { HandleForm } from "@/components/handle-form";
import { NotConfigured } from "@/components/not-configured";
import { SignInButton } from "@/components/sign-in";
import { SubmitButton } from "@/components/submit-button";
import { formatDate } from "@/lib/format";
import { suggestHandle } from "@/lib/handles";
import { PlansForm } from "@/components/plans-form";
import { rowsFromPlans, sanitizePlans } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import {
  createOrg,
  deleteAccount,
  deleteOrg,
  joinOrg,
  leaveOrg,
  renameDevice,
  revokeDevice,
  savePlans,
  setPublic,
} from "./actions";

export const metadata: Metadata = { title: "Account" };

type Device = { id: string; name: string; created_at: string; last_push_at: string | null };
type MyOrg = { slug: string; name: string; role: string; public: boolean; invite_code: string; member_count: number };

export default async function MePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const flash = <Flash ok={first(sp.ok)} error={first(sp.error)} />;
  const supabase = await createClient();

  if (!supabase) {
    return (
      <Shell>
        <div className="max-w-2xl">
          <NotConfigured what="Sign-in, device linking and plans will work here" />
        </div>
      </Shell>
    );
  }

  const user = await getSessionUser(supabase);
  if (!user) {
    return (
      <Shell>
        {flash}
        <p className="mt-6 max-w-[56ch] text-lg text-ink-2">
          Sign in to link devices, set your plans for ROI, and choose whether your profile is public. We use your GitHub account
          for identity only.
        </p>
        <div className="mt-8">
          <SignInButton next="/me" />
        </div>
      </Shell>
    );
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("handle, public, plans")
    .eq("id", user.id)
    .maybeSingle<{ handle: string; public: boolean; plans: unknown }>();

  if (!profile) {
    return (
      <Shell>
        {flash}
        <div className="mt-6">
          <HandleForm suggestion={suggestHandle(user.login)} next="/me" />
        </div>
      </Shell>
    );
  }

  const [{ data: devices }, { data: orgs }] = await Promise.all([
    supabase.from("devices").select("id, name, created_at, last_push_at").order("created_at", { ascending: false }),
    supabase.rpc("my_orgs"),
  ]);
  const admin = createAdminClient();
  const active = new Set<string>();
  if (admin) {
    const { data: tokens } = await admin.from("api_tokens").select("device_id").eq("user_id", user.id);
    for (const t of tokens ?? []) active.add(t.device_id as string);
  }

  return (
    <Shell handle={profile.handle}>
      {flash}

      <Block title="Profile">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p>
              <Link href={`/u/${profile.handle}`} className="font-mono font-semibold text-ink underline">
                /u/{profile.handle}
              </Link>
            </p>
            <p className="mt-1 text-sm text-ink-2">
              {profile.public
                ? "Public: on leaderboards, badges and your profile page."
                : "Private: only you can see your profile. You are not on any leaderboard."}
            </p>
          </div>
          <form action={setPublic}>
            <input type="hidden" name="public" value={profile.public ? "false" : "true"} />
            <SubmitButton className={profile.public ? buttonClass : primaryButtonClass}>{profile.public ? "Make private" : "Make public"}</SubmitButton>
          </form>
        </div>
      </Block>

      <Block
        id="plans"
        title="Plans"
        note="What you pay per month, every seat. Used for ROI. Several plans from one provider add up; leave a provider on None if you pay per token."
      >
        <PlansForm
          key={JSON.stringify(profile.plans ?? {})}
          action={savePlans}
          initial={{ rows: rowsFromPlans(sanitizePlans(profile.plans)), v: 0 }}
        />
      </Block>

      <Block title="Devices" note="Each machine you linked with the CLI. Revoking stops future pushes; past usage stays.">
        {!devices?.length ? (
          <p className="text-ink-2">
            No devices linked yet. Run <code className="font-mono text-[0.9em] text-ink">npx tokenmaxxing-cli link</code> in a terminal and
            open the URL it prints.
          </p>
        ) : (
          <ul className="divide-y-2 divide-line border-y-2 border-line">
            {(devices as Device[]).map((d) => {
              const on = !admin || active.has(d.id);
              return (
                <li key={d.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <form action={renameDevice} className="flex min-w-0 flex-1 gap-2">
                    <input type="hidden" name="id" value={d.id} />
                    <label className="sr-only" htmlFor={`name-${d.id}`}>Device name</label>
                    <input id={`name-${d.id}`} name="name" defaultValue={d.name} maxLength={64} className={`${inputClass} max-w-xs`} />
                    <SubmitButton className={buttonClass}>Rename</SubmitButton>
                  </form>
                  <div className="flex items-center justify-between gap-4 sm:justify-end">
                    <p className="text-sm text-ink-2">
                      {on ? "Last push " : "Revoked. Last push "}
                      <span className="num font-semibold text-ink">{formatDate(d.last_push_at)}</span>
                    </p>
                    {on && admin && (
                      <form action={revokeDevice}>
                        <input type="hidden" name="id" value={d.id} />
                        <SubmitButton className={dangerButtonClass}>Revoke</SubmitButton>
                      </form>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Block>

      <Block title="Orgs" note="Your totals count toward every org you are in. Members see each other; outsiders see public members only.">
        {(orgs as MyOrg[] | null)?.length ? (
          <ul className="mb-8 divide-y-2 divide-line border-y-2 border-line">
            {(orgs as MyOrg[]).map((o) => (
              <li key={o.slug} className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <Link href={`/orgs/${o.slug}`} className="font-semibold underline">{o.name}</Link>
                  <p className="text-sm text-ink-2">
                    {o.role === "owner" ? "Owner" : "Member"}, {o.member_count} {o.member_count === 1 ? "member" : "members"},{" "}
                    {o.public ? "public" : "private"}. Invite code <span className="font-mono font-semibold text-ink">{o.invite_code}</span>
                  </p>
                </div>
                {o.role === "owner" ? (
                  <details className="sm:text-right">
                    <summary className={`${dangerButtonClass} cursor-pointer list-none`}>Delete org</summary>
                    <form action={deleteOrg} className="mt-2 flex flex-col gap-2 sm:items-end">
                      <input type="hidden" name="slug" value={o.slug} />
                      <label htmlFor={`del-org-${o.slug}`} className="text-xs text-ink-2">
                        Type <span className="font-mono font-semibold text-ink">{o.slug}</span> to permanently delete this org and remove all members.
                      </label>
                      <div className="flex gap-2">
                        <input
                          id={`del-org-${o.slug}`}
                          name="confirm"
                          required
                          autoComplete="off"
                          spellCheck={false}
                          placeholder={o.slug}
                          className={`${inputClass} w-40 font-mono text-sm`}
                        />
                        <SubmitButton className={dangerButtonClass} pendingLabel="Deleting…">Confirm</SubmitButton>
                      </div>
                    </form>
                  </details>
                ) : (
                  <form action={leaveOrg}>
                    <input type="hidden" name="slug" value={o.slug} />
                    <SubmitButton className={buttonClass}>Leave</SubmitButton>
                  </form>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="grid gap-8 md:grid-cols-2">
          <form action={createOrg} className="space-y-3">
            <p className="display text-2xl">Start an org</p>
            <label className="block">
              <span className="text-sm font-semibold">Name</span>
              <input name="name" required maxLength={64} className={`${inputClass} mt-1`} />
            </label>
            <label className="block">
              <span className="text-sm font-semibold">URL, /orgs/…</span>
              <input name="slug" maxLength={32} pattern="[a-z0-9\-]{2,32}" placeholder="from the name" spellCheck={false} className={`${inputClass} mt-1 font-mono`} />
            </label>
            <label className="flex items-center gap-2 text-sm text-ink-2">
              <input type="checkbox" name="public" defaultChecked className="h-4 w-4 accent-[var(--accent)]" />
              Show on the org leaderboard
            </label>
            <SubmitButton className={primaryButtonClass}>Create org</SubmitButton>
          </form>
          <form action={joinOrg} className="space-y-3">
            <p className="display text-2xl">Join with an invite code</p>
            <label className="block">
              <span className="text-sm font-semibold">Invite code</span>
              <input name="code" required maxLength={16} spellCheck={false} autoCapitalize="characters" className={`${inputClass} mt-1 font-mono uppercase`} />
            </label>
            <SubmitButton className={buttonClass}>Join org</SubmitButton>
          </form>
        </div>
      </Block>

      <Block title="Session">
        <div className="flex flex-col gap-8 md:flex-row md:justify-between">
          <form action="/auth/signout" method="post">
            <SubmitButton plainPost className={buttonClass}>Sign out</SubmitButton>
          </form>
          {admin && (
            <form action={deleteAccount} className="max-w-sm space-y-2">
              <label htmlFor="confirm" className="block text-sm text-ink-2">
                Delete your account, devices and every pushed row, immediately. Orgs you own go too. See{" "}
                <Link href="/privacy#retention-and-deletion" className="font-semibold text-ink underline">
                  retention and deletion
                </Link>{" "}
                in the privacy policy. Type <span className="font-mono font-semibold text-ink">{profile.handle}</span> to confirm.
              </label>
              <div className="flex gap-2">
                <input id="confirm" name="confirm" autoComplete="off" spellCheck={false} className={`${inputClass} font-mono`} />
                <SubmitButton className={dangerButtonClass}>Delete account</SubmitButton>
              </div>
            </form>
          )}
        </div>
      </Block>
    </Shell>
  );
}

function Shell({ children, handle }: { children: React.ReactNode; handle?: string }) {
  return (
    <div className="mx-auto max-w-4xl px-4 pt-10 sm:px-6 md:pt-14">
      <h1 className="display mb-6 break-words text-[3.4rem] sm:text-7xl">{handle ? `@${handle}` : "Account"}</h1>
      {children}
    </div>
  );
}

function Block({ id, title, note, children }: { id?: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="sticker mt-10 scroll-mt-6 px-5 py-6 sm:px-7">
      <h2 className="display text-3xl">{title}</h2>
      {note && <p className="mt-1.5 max-w-[64ch] text-sm text-ink-2">{note}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}
