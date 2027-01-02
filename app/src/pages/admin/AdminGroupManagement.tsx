import AdminGroupCreator from '@/components/admin/AdminGroupCreator';
import { useAuth } from '@/hooks/useAuth';
import { Users } from 'lucide-react';

export default function AdminGroupManagement() {
  const { user } = useAuth();

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="flex items-start gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700 dark:bg-amber-400/10 dark:text-amber-300">
          <Users className="h-5 w-5" aria-hidden="true" />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">Group management</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Create an operational group and issue a join code. The server limits the communities available to your role.
          </p>
        </div>
      </header>
      <AdminGroupCreator />
      <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">
        Signed in as {user?.name || user?.email || 'administrator'}. Group memberships and invitations are recorded in the application database.
      </p>
    </div>
  );
}
