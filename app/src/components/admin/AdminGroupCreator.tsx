import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { getSupabaseAccessToken } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Copy, Plus, Users } from 'lucide-react';

type CommunityOption = { id: string; name: string; role?: string };

type CreatedGroup = {
  group: { id: number; name: string };
  inviteCode: string;
};

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getSupabaseAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export default function AdminGroupCreator() {
  const utils = trpc.useUtils();
  const { user, isSuperAdmin } = useAuth();
  const isPlatformAdmin = isSuperAdmin || user?.role === 'elevated_admin';
  const { data: myCommunities, isLoading: myCommunitiesLoading } =
    trpc.community.myCommunities.useQuery(undefined, { enabled: Boolean(user) });
  const { data: allCommunities, isLoading: allCommunitiesLoading } =
    trpc.community.listForRoleManagement.useQuery(undefined, { enabled: isPlatformAdmin });

  const communityOptions: CommunityOption[] = isPlatformAdmin
    ? ((allCommunities ?? []) as CommunityOption[])
    : ((myCommunities ?? [])
      .filter((community) => ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(community.role))
      .map((community) => ({ id: community.id, name: community.name, role: community.role })));

  const [communityId, setCommunityId] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('General');
  const [description, setDescription] = useState('');
  const [privacySetting, setPrivacySetting] = useState<'private' | 'public'>('private');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdGroup, setCreatedGroup] = useState<CreatedGroup | null>(null);

  const activeCommunityId = communityId || communityOptions[0]?.id || '';
  const isLoading = isPlatformAdmin ? allCommunitiesLoading : myCommunitiesLoading;

  useEffect(() => {
    if (communityId && !communityOptions.some((community) => community.id === communityId)) {
      setCommunityId('');
    }
  }, [communityId, communityOptions]);

  if (!isLoading && communityOptions.length === 0) return null;
  if (isLoading && communityOptions.length === 0) return null;

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeCommunityId) {
      toast.error('Choose a community before creating the group.');
      return;
    }
    setIsSubmitting(true);
    setCreatedGroup(null);
    try {
      const response = await fetch('/api/groups/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({
          name: name.trim(),
          communityId: activeCommunityId,
          category: category.trim() || 'General',
          description: description.trim() || undefined,
          privacySetting,
        }),
      });
      const body = await response.json();
      if (!response.ok) {
        const message = typeof body?.message === 'string'
          ? body.message
          : typeof body?.error === 'string' ? body.error : 'Group creation failed.';
        throw new Error(message);
      }
      setCreatedGroup(body as CreatedGroup);
      setName('');
      setDescription('');
      toast.success('Group created. Share its join code with members.');
      await utils.community.myGroups.invalidate();
      await utils.community.listForRoleManagement.invalidate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Group creation failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const copyInviteCode = async () => {
    if (!createdGroup?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(createdGroup.inviteCode);
      toast.success('Group join code copied.');
    } catch {
      toast.error('Could not copy the join code. Select and copy it manually.');
    }
  };

  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700 dark:bg-amber-400/10 dark:text-amber-300">
          <Users className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="font-semibold text-zinc-950 dark:text-white">Create a joinable group</h2>
          <p className="mt-1 text-sm leading-5 text-zinc-500 dark:text-zinc-400">
            Create a real group with a unique join code. Platform admins can select any active community; Community Owners and Admins are restricted to their own communities.
          </p>
        </div>
      </div>

      <form onSubmit={handleCreate} className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300 sm:col-span-2">
          Community
          <select
            value={activeCommunityId}
            onChange={(event) => setCommunityId(event.target.value)}
            disabled={isLoading || communityOptions.length === 0}
            className="mt-1 min-h-11 w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm font-normal text-zinc-900 outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          >
            {communityOptions.map((community) => (
              <option key={community.id} value={community.id}>{community.name}</option>
            ))}
          </select>
        </label>

        <label className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">
          Group name
          <input
            required
            minLength={3}
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Bible Study Circle"
            className="mt-1 min-h-11 w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm font-normal text-zinc-900 outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
        </label>

        <label className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">
          Category
          <input
            maxLength={100}
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            placeholder="General"
            className="mt-1 min-h-11 w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm font-normal text-zinc-900 outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
        </label>

        <label className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300 sm:col-span-2">
          Description
          <textarea
            maxLength={1500}
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="What is this group for?"
            className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-normal text-zinc-900 outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
        </label>

        <label className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">
          Visibility
          <select
            value={privacySetting}
            onChange={(event) => setPrivacySetting(event.target.value as 'private' | 'public')}
            className="mt-1 min-h-11 w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm font-normal text-zinc-900 outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          >
            <option value="private">Private — join by code</option>
            <option value="public">Public — join by code</option>
          </select>
        </label>

        <div className="flex items-end">
          <Button type="submit" disabled={isSubmitting || isLoading || !activeCommunityId || name.trim().length < 3} className="min-h-11 w-full">
            {isSubmitting ? 'Creating group…' : <><Plus className="mr-2 h-4 w-4" /> Create group</>}
          </Button>
        </div>
      </form>

      {createdGroup ? (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/20">
          <p className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
            {createdGroup.group.name} is ready
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="rounded-lg bg-white px-3 py-2 font-mono text-base font-bold tracking-[0.16em] text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100">
              {createdGroup.inviteCode}
            </code>
            <Button type="button" size="sm" variant="outline" onClick={() => void copyInviteCode()}>
              <Copy className="mr-1.5 h-4 w-4" /> Copy code
            </Button>
          </div>
          <p className="mt-2 text-xs text-emerald-800 dark:text-emerald-300">
            You have been added as the group teacher. Existing members can return through their saved group link.
          </p>
        </div>
      ) : null}
    </section>
  );
}
