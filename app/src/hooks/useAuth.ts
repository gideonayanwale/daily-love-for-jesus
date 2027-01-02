import { trpc } from "@/providers/trpc";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { LOGIN_PATH } from "@/const";
import { isSupabaseConfigured, supabase, type SupabaseSession } from "@/lib/supabase";

type UseAuthOptions = {
  redirectOnUnauthenticated?: boolean;
  redirectPath?: string;
};

export function useAuth(options?: UseAuthOptions) {
  const { redirectOnUnauthenticated = false, redirectPath = LOGIN_PATH } =
    options ?? {};

  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const securityEventMutation = trpc.notifications.recordSecurityEvent.useMutation();
  const [session, setSession] = useState<SupabaseSession | null>(null);
  const [isAuthChecking, setIsAuthChecking] = useState(true);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, currentSession) => {
        // Keep the Supabase auth callback synchronous. Calling getSession or
        // waiting on API work from inside this callback can deadlock the auth lock.
        setSession(currentSession);
        setIsAuthChecking(false);
      },
    );

    return () => subscription.unsubscribe();
  }, []);

  const {
    data: dbUser,
    isLoading: isDbLoading,
    error,
    refetch,
  } = trpc.auth.me.useQuery(undefined, {
    enabled: !!session,
    staleTime: 1000 * 60 * 5,
    retry: false,
  });

  const logout = useCallback(async () => {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) {
      console.error("[auth] Supabase sign-out failed:", signOutError.message);
    }
    void utils.invalidate();
    navigate(redirectPath);
  }, [navigate, redirectPath, utils]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      if (!isSupabaseConfigured) {
        throw new Error("Authentication is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY for this deployment.");
      }
      const result = await supabase.auth.signInWithPassword({ email, password });
      if (!result.error && result.data.session) {
        // Authentication success must not wait for the application profile API.
        // The dashboard handles profile loading and reports its own failure state.
        void utils.auth.me.invalidate().catch((error: unknown) => {
          console.error("[auth] Profile refresh after sign-in failed:", error);
        });
        void securityEventMutation.mutateAsync({ eventType: "sign_in" }).catch((error: unknown) => {
          console.warn("[auth] Sign-in notification could not be recorded:", error);
        });
      }
      return result;
    },
    [utils, securityEventMutation],
  );

  const signUp = useCallback(
    async (email: string, password: string, name?: string) => {
      if (!isSupabaseConfigured) {
        throw new Error("Authentication is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY for this deployment.");
      }
      const result = await supabase.auth.signUp({
        email,
        password,
        options: { data: { name, full_name: name } },
      });
      if (!result.error && result.data.session) {
        void utils.auth.me.invalidate().catch((error: unknown) => {
          console.error("[auth] Profile refresh after sign-up failed:", error);
        });
        void securityEventMutation.mutateAsync({ eventType: "account_created" }).catch((error: unknown) => {
          console.warn("[auth] Account-created notification could not be recorded:", error);
        });
      }
      return result;
    },
    [utils, securityEventMutation],
  );

  const isLoading = isAuthChecking || (!!session && isDbLoading);
  const isAuthenticated = !!session;
  // Keep verified database profile state separate from the session-backed
  // presentation fallback; the fallback is never an authorization profile.
  const hasProfile = !!dbUser;
  // Server-computed from verified Supabase identity and the platform_admin_settings authority pointer.
  const isSuperAdmin = dbUser?.isSuperAdmin === true;

  const user = useMemo(() => {
    if (dbUser) return dbUser;
    if (session?.user) {
      return {
        id: session.user.id,
        email: session.user.email ?? null,
        name: session.user.user_metadata?.full_name ?? session.user.user_metadata?.name ?? null,
        avatar: session.user.user_metadata?.avatar_url ?? null,
        role: "user" as const,
        createdAt: new Date(),
        updatedAt: new Date(),
        lastSignInAt: new Date(),
      };
    }
    return null;
  }, [dbUser, session]);

  useEffect(() => {
    if (redirectOnUnauthenticated && !isLoading && !isAuthenticated) {
      const currentPath = window.location.pathname;
      if (currentPath !== redirectPath) navigate(redirectPath);
    }
  }, [redirectOnUnauthenticated, isLoading, isAuthenticated, navigate, redirectPath]);

  return useMemo(
    () => ({
      user,
      session,
      isAuthenticated,
      hasProfile,
      isSuperAdmin,
      isLoading,
      error,
      signIn,
      signUp,
      logout,
      refresh: refetch,
    }),
    [user, session, isAuthenticated, hasProfile, isSuperAdmin, isLoading, error, signIn, signUp, logout, refetch],
  );
}
