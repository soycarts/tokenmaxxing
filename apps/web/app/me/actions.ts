"use server";

import { redirect } from "next/navigation";
import { suggestSlug } from "@/lib/handles";
import { HANDLE_RE, SLUG_RE } from "@/lib/periods";
import { applyPlanOp, invalidRows, rowsFromForm, sanitizePlans, type PlansFormState } from "@/lib/plans";
import { safeNext } from "@/lib/redirect";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getSessionUser } from "@/lib/supabase/server";

/**
 * Account mutations. Every action re-derives the user from the verified session; nothing is
 * trusted from the form except the values being changed. RLS and column grants in
 * supabase/schema.sql are the second line of defence.
 */

function back(to: string, key: "ok" | "error", message: string): never {
  let u: URL;
  try {
    u = new URL(to, "https://x.invalid");
  } catch {
    u = new URL("/me", "https://x.invalid");
  }
  if (u.origin !== "https://x.invalid" || u.pathname.startsWith("//")) {
    u = new URL("/me", "https://x.invalid");
  }
  u.searchParams.set(key, message);
  redirect(`${u.pathname}${u.search}${u.hash}`);
}

async function requireUser() {
  const supabase = await createClient();
  if (!supabase) back("/me", "error", "The database is not connected yet.");
  const user = await getSessionUser(supabase);
  if (!user) back("/me", "error", "Sign in first.");
  return { supabase, user };
}

export async function createProfile(form: FormData) {
  const next = safeNext(form.get("next"));
  const { supabase, user } = await requireUser();
  const handle = String(form.get("handle") ?? "").trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) back(next, "error", "Handles are 3 to 24 characters: lowercase letters, digits and dashes.");

  const { error } = await supabase.from("profiles").insert({
    id: user.id,
    handle,
    display_name: user.name?.slice(0, 64) ?? null,
    avatar_url: user.avatarUrl?.slice(0, 512) ?? null,
  });
  if (error) {
    if (error.code === "23505") back(next, "error", error.message.includes("pkey") ? "You already have a handle." : `@${handle} is taken.`);
    back(next, "error", "Could not save the handle.");
  }
  back(next, "ok", `You are @${handle}.`);
}

export async function setPublic(form: FormData) {
  const { supabase, user } = await requireUser();
  const makePublic = form.get("public") === "true";
  const { error } = await supabase.from("profiles").update({ public: makePublic }).eq("id", user.id);
  if (error) back("/me", "error", "Could not change visibility.");
  back("/me", "ok", makePublic ? "Your profile is public." : "Your profile is private.");
}

/**
 * The /me plans form (used with useActionState, so it also works without JavaScript). The
 * add/remove buttons post `op=add:<provider>` / `op=remove:<provider>:<i>` and get the edited
 * rows back unsaved; anything else (the Save button, or Enter) saves.
 */
export async function savePlans(prev: PlansFormState, form: FormData): Promise<PlansFormState> {
  const op = String(form.get("op") ?? "save");
  const rows = rowsFromForm(form);
  if (op.startsWith("add:") || op.startsWith("remove:")) {
    return { rows: applyPlanOp(rows, op), v: (prev?.v ?? 0) + 1 };
  }
  const bad = invalidRows(rows);
  if (bad > 0) {
    return {
      rows,
      v: (prev?.v ?? 0) + 1,
      error: `${bad === 1 ? "One row is" : `${bad} rows are`} invalid: seats must be 1 to 99 and a custom amount $0.01 to $10,000 a month. Nothing was saved.`,
    };
  }
  const { supabase, user } = await requireUser();
  const plans = sanitizePlans(form);
  const { error } = await supabase.from("profiles").update({ plans }).eq("id", user.id);
  if (error) back("/me", "error", "Could not save plans.");
  back("/me", "ok", "Plans saved.");
}

export async function renameDevice(form: FormData) {
  const { supabase, user } = await requireUser();
  const id = String(form.get("id") ?? "");
  const name = String(form.get("name") ?? "").trim().slice(0, 64);
  if (!name) back("/me", "error", "Device names can't be empty.");
  const { data, error } = await supabase.from("devices").update({ name }).eq("id", id).eq("user_id", user.id).select("id");
  if (error) back("/me", "error", "Could not rename the device.");
  if (!data?.length) back("/me", "error", "Device not found.");
  back("/me", "ok", "Device renamed.");
}

export async function revokeDevice(form: FormData) {
  const { user } = await requireUser();
  const admin = createAdminClient();
  if (!admin) back("/me", "error", "Revoking needs the server key, which is not configured.");
  const id = String(form.get("id") ?? "");
  const { data, error } = await admin.from("api_tokens").delete().eq("device_id", id).eq("user_id", user.id).select("device_id");
  if (error) back("/me", "error", "Could not revoke the device.");
  if (!data?.length) back("/me", "error", "Device was already revoked or not found.");
  back("/me", "ok", "Device revoked. Its past usage stays; it can no longer push.");
}

export async function createOrg(form: FormData) {
  const { supabase } = await requireUser();
  const name = String(form.get("name") ?? "").trim().slice(0, 64);
  const slug = (String(form.get("slug") ?? "").trim().toLowerCase() || suggestSlug(name)).slice(0, 32);
  if (!name) back("/me", "error", "Give the org a name.");
  if (!SLUG_RE.test(slug)) back("/me", "error", "Org URLs are 2 to 32 characters: lowercase letters, digits and dashes.");
  const { error } = await supabase.rpc("create_org", { p_slug: slug, p_name: name, p_public: form.get("public") === "on" });
  if (error) back("/me", "error", error.code === "23505" ? `/orgs/${slug} is taken.` : "Could not create the org.");
  back("/me", "ok", `Created ${name}. Share the invite code with your team.`);
}

export async function joinOrg(form: FormData) {
  const { supabase } = await requireUser();
  const code = String(form.get("code") ?? "").trim();
  if (!code) back("/me", "error", "Paste an invite code.");
  const { data, error } = await supabase.rpc("join_org", { p_code: code });
  if (error) back("/me", "error", error.code === "P0002" ? "No org has that invite code." : "Could not join the org.");
  back("/me", "ok", `Joined /orgs/${data}.`);
}

export async function leaveOrg(form: FormData) {
  const { supabase, user } = await requireUser();
  const slug = String(form.get("slug") ?? "");
  const { data: org } = await supabase.from("orgs").select("id, owner_id").eq("slug", slug).maybeSingle();
  if (!org) back("/me", "error", "Org not found.");
  if (org.owner_id === user.id) back("/me", "error", "Owners cannot leave their own org; delete the org instead.");
  const { error } = await supabase.from("org_members").delete().eq("org_id", org.id).eq("user_id", user.id);
  if (error) back("/me", "error", "Could not leave the org.");
  back("/me", "ok", "Left the org.");
}

export async function deleteOrg(form: FormData) {
  const { supabase, user } = await requireUser();
  const slug = String(form.get("slug") ?? "").trim().toLowerCase();
  const confirm = String(form.get("confirm") ?? "").trim().toLowerCase();
  if (!slug || confirm !== slug) back("/me", "error", "Type the org URL slug exactly to confirm deletion.");
  const { data, error } = await supabase.from("orgs").delete().eq("slug", slug).eq("owner_id", user.id).select("name");
  if (error) back("/me", "error", "Could not delete the org.");
  if (!data?.length) back("/me", "error", "Org not found.");
  back("/me", "ok", `Deleted ${data[0].name}.`);
}

export async function deleteAccount(form: FormData) {
  const { supabase, user } = await requireUser();
  const { data: profile } = await supabase.from("profiles").select("handle").eq("id", user.id).maybeSingle();
  const confirm = String(form.get("confirm") ?? "").trim().toLowerCase();
  if (!profile || confirm !== profile.handle) back("/me", "error", "Type your handle exactly to confirm.");
  const admin = createAdminClient();
  if (!admin) back("/me", "error", "Deleting needs the server key, which is not configured.");
  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) back("/me", "error", "Could not delete the account.");
  try {
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    /* session already invalidated with the deleted user */
  }
  back("/me", "ok", "Your account and data have been deleted.");
}
