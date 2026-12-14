import { NextResponse } from "next/server";
import { safeNext } from "@/lib/redirect";
import { createClient } from "@/lib/supabase/server";

/** Starts GitHub OAuth (PKCE). POST only so links cannot trigger OAuth flows. */
export async function POST(request: Request) {
  const origin = new URL(request.url).origin;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "invalid_form" }, { status: 400 });
  }
  const next = safeNext(form.get("next"));
  const supabase = await createClient();
  if (!supabase) return NextResponse.redirect(new URL("/me", origin), 303);

  const redirectTo = `${origin}/auth/callback?next=${encodeURIComponent(next)}`;
  const { data, error } = await supabase.auth.signInWithOAuth({ provider: "github", options: { redirectTo } });
  if (error || !data.url) {
    return NextResponse.redirect(new URL(`/me?error=${encodeURIComponent("GitHub sign-in could not start.")}`, origin), 303);
  }
  return NextResponse.redirect(data.url, 303);
}
