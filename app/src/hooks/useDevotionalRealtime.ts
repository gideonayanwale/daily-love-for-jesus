import { useEffect } from "react";
import { trpc } from "@/providers/trpc";
import { supabase } from "@/lib/supabase";

export default function useDevotionalRealtime(): void {
  const utils = trpc.useUtils();

  useEffect(() => {
    const publicChannel = supabase
      .channel("devotionals", { config: { private: true } })
      .on("broadcast", { event: "devotional_changed" }, () => {
        void utils.devotional.list.invalidate();
        void utils.devotional.today.invalidate();
      })
      .subscribe();

    let adminChannel: ReturnType<typeof supabase.channel> | null = null;
    const syncAdminChannel = (session: { access_token: string } | null) => {
      if (session && !adminChannel) {
        adminChannel = supabase
          .channel("admin:devotionals", { config: { private: true } })
          .on("broadcast", { event: "devotional_changed" }, () => {
            void utils.devotional.adminList.invalidate();
          })
          .on("broadcast", { event: "telegram_message_received" }, () => {
            void utils.telegram.messages.invalidate();
            void utils.devotional.adminList.invalidate();
          })
          .subscribe();
      } else if (!session && adminChannel) {
        void supabase.removeChannel(adminChannel);
        adminChannel = null;
      }
    };

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      syncAdminChannel(session);
    });

    return () => {
      authListener.subscription.unsubscribe();
      void supabase.removeChannel(publicChannel);
      if (adminChannel) void supabase.removeChannel(adminChannel);
    };
  }, [utils]);
}
