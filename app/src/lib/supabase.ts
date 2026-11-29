import { createClient, type Session } from "@supabase/supabase-js";

const configuredUrl = (import.meta.env.VITE_SUPABASE_URL ?? "").trim().replace(/\/$/, "");
const configuredKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? "").trim();

export const isSupabaseConfigured = (() => {
  if (!configuredUrl || !configuredKey) return false;
  try {
    const parsed = new URL(configuredUrl);
    return (parsed.protocol === "https:" || parsed.hostname === "localhost") &&
      parsed.hostname.length > 0;
  } catch {
    return false;
  }
})();

const supabaseUrl = isSupabaseConfigured
  ? configuredUrl
  : "https://supabase-not-configured.invalid";
const supabaseKey = isSupabaseConfigured ? configuredKey : "missing-public-anon-key";

const REQUEST_TIMEOUT_MS = 15_000;

async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const callerSignal = init?.signal;
  const abortFromCaller = () => controller.abort(callerSignal?.reason);

  if (callerSignal?.aborted) {
    abortFromCaller();
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }

  const timeout = setTimeout(() => {
    controller.abort(new DOMException(
      "Supabase request timed out. Check your connection and project configuration.",
      "TimeoutError",
    ));
  }, REQUEST_TIMEOUT_MS);

  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }
}

export type SupabaseSession = Session;

export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    flowType: "pkce",
  },
  global: {
    fetch: fetchWithTimeout,
    headers: { "X-Client-Info": "daily-love-for-jesus-web" },
  },
});

export async function getSupabaseAccessToken(): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      console.error("[auth] Unable to read Supabase session:", error.message);
      return null;
    }
    return data.session?.access_token ?? null;
  } catch (error) {
    console.error("[auth] Unable to read Supabase session:", error);
    return null;
  }
}
