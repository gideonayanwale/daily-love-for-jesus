import { createTRPCReact } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import superjson from "superjson";
import type { AppRouter } from "@/types/trpc-router";
export type { AppRouter };
import type { ReactNode } from "react";
import { getSupabaseAccessToken } from "@/lib/supabase";
import { getAnonymousAnalyticsHeaders } from "@/lib/analytics";

// tRPC client is a shared non-component export by design.\n// eslint-disable-next-line react-refresh/only-export-components\nexport const trpc = createTRPCReact<AppRouter>();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});
const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
const API_REQUEST_TIMEOUT_MS = 15_000;

async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const callerSignal = init?.signal;
  const abortFromCaller = () => controller.abort(callerSignal?.reason);

  if (callerSignal?.aborted) abortFromCaller();
  else callerSignal?.addEventListener("abort", abortFromCaller, { once: true });

  const timeout = setTimeout(() => {
    controller.abort(new DOMException(
      "The application API did not respond within 15 seconds.",
      "TimeoutError",
    ));
  }, API_REQUEST_TIMEOUT_MS);

  try {
    return await globalThis.fetch(input, {
      ...(init ?? {}),
      credentials: "include",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }
}

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: `${apiBase}/api/trpc`,
      transformer: superjson,
      async headers() {
        const token = await getSupabaseAccessToken();
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        if (typeof window !== "undefined") {
          headers["x-client-path"] = window.location.pathname;
          Object.assign(headers, getAnonymousAnalyticsHeaders());
        }
        return headers;
      },
      fetch: fetchWithTimeout,
    }),
  ],
});

export function TRPCProvider({ children }: { children: ReactNode }) {
  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    </trpc.Provider>
  );
}
