import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { getSupabaseAccessToken } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Loader2, Crown, ShieldCheck, UserCheck, RefreshCw } from 'lucide-react';
import { useDatabaseRealtimeRefresh } from '@/hooks/useDatabaseRealtimeRefresh';

type DirectoryUser = {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
};

type PendingCommunity = {
  community: { id: string; name: string; description?: string | null };
  creator?: { id?: string | null; name?: string | null; email?: string | null } | null;
};

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getSupabaseAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function readApiResponse<T>(response: Response): Promise<T> {
  const body = await response.text();
  let payload: unknown;
  try {
    payload = body ? JSON.parse(body) : null;
  } catch {
    throw new Error(`The server returned an invalid response (HTTP ${response.status}). Please refresh and try again.`);
  }
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'message' in payload
      ? String((payload as { message: unknown }).message)
      : payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : `Request failed (HTTP ${response.status}).`;
    throw new Error(message);
  }
  return payload as T;
}

export default function CommunityOwnerAdmin() {
  const utils = trpc.useUtils();
  const { user, isSuperAdmin } = useAuth();
  const [selectedCommunityId, setSelectedCommunityId] = useState('');
  const [selectedOwnerId, setSelectedOwnerId] = useState('');
  const [pendingCommunities, setPendingCommunities] = useState<PendingCommunity[]>([]);
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUser[]>([]);
  const [ownerSelections, setOwnerSelections] = useState<Record<string, string>>({});
  const [isLoadingAdminData, setIsLoadingAdminData] = useState(false);
  const [busyCommunityId, setBusyCommunityId] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const { data: communityRows, isLoading: communitiesLoading, error: communitiesError } =
    trpc.community.listForRoleManagement.useQuery();

  const groupedCommunities = useMemo(() => {
    const map = new Map<string, {
      id: string;
      name: string;
      owners: Array<{ userId: string; name: string | null; email: string | null }>;
    }>();
    for (const row of communityRows ?? []) {
      let item = map.get(row.id);
      if (!item) {
        item = { id: row.id, name: row.name, owners: [] };
        map.set(row.id, item);
      }
      if (row.ownerUserId && !item.owners.some((owner) => owner.userId === row.ownerUserId)) {
        item.owners.push({
          userId: row.ownerUserId,
          name: row.ownerName,
          email: row.ownerEmail,
        });
      }
    }
    return Array.from(map.values());
  }, [communityRows]);

  const activeCommunityId = selectedCommunityId || groupedCommunities[0]?.id || '';
  const { data: candidates, isLoading: candidatesLoading } =
    trpc.community.listOwnerCandidates.useQuery(
      { communityId: activeCommunityId },
      { enabled: Boolean(activeCommunityId) },
    );

  const assignOwner = trpc.community.assignOwner.useMutation({
    onSuccess: async () => {
      toast.success('Community Owner assigned.');
      setSelectedOwnerId('');
      await Promise.all([
        utils.community.listForRoleManagement.invalidate(),
        utils.community.listOwnerCandidates.invalidate(),
      ]);
    },
    onError: (error) => toast.error(error.message),
  });

  const loadAdminData = useCallback(async () => {
    try {
      const headers = await authHeaders();
      setIsLoadingAdminData(true);
      const [pendingResponse, usersResponse] = await Promise.all([
        fetch('/api/communities/pending', { headers }),
        fetch('/api/admin/users', { headers }),
      ]);
      const [pending, users] = await Promise.all([
        readApiResponse<PendingCommunity[]>(pendingResponse),
        readApiResponse<DirectoryUser[]>(usersResponse),
      ]);
      setPendingCommunities(Array.isArray(pending) ? pending : []);
      setDirectoryUsers(Array.isArray(users) ? users : []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load role administration data.');
    } finally {
      setIsLoadingAdminData(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Async role data is loaded from authenticated admin endpoints.
    void loadAdminData();
  }, [loadAdminData]);

  useDatabaseRealtimeRefresh(loadAdminData);

  const decideCommunity = async (item: PendingCommunity, approve: boolean) => {
    const ownerUserId = ownerSelections[item.community.id] || item.creator?.id || '';
    if (approve && !ownerUserId) {
      toast.error('Choose a registered Community Owner before approving this fellowship.');
      return;
    }
    setBusyCommunityId(item.community.id);
    try {
      const response = await fetch(`/api/communities/${item.community.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ approve, ...(approve ? { ownerUserId } : {}) }),
      });
      await readApiResponse<{ success?: boolean }>(response);
      toast.success(approve ? 'Community approved and owner appointed.' : 'Community rejected.');
      await Promise.all([loadAdminData(), utils.community.listForRoleManagement.invalidate()]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Community approval failed.');
    } finally {
      setBusyCommunityId(null);
    }
  };

  const changeElevatedAdmin = async (targetUserId: string, targetRole: 'elevated_admin' | 'user') => {
    setBusyUserId(targetUserId);
    try {
      const response = await fetch('/api/admin/elevate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ targetUserId, targetRole }),
      });
      await readApiResponse<{ success?: boolean }>(response);
      toast.success(targetRole === 'elevated_admin' ? 'Elevated Admin appointed.' : 'Elevated Admin access revoked.');
      await loadAdminData();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Platform role change failed.');
    } finally {
      setBusyUserId(null);
    }
  };

  if (communitiesError) {
    return <p className="text-sm text-rose-600">{communitiesError.message}</p>;
  }

  return (
    <div className="space-y-8 max-w-4xl">
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-bold text-base text-zinc-900 dark:text-zinc-100">Community Owner assignments</h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Elevated Admins appoint owners from active members of each approved community.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void utils.community.listForRoleManagement.invalidate()}>
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
          </Button>
        </div>

        {communitiesLoading ? (
          <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin" /></div>
        ) : groupedCommunities.length === 0 ? (
          <p className="text-sm text-zinc-500 py-4">No approved communities are available for owner assignment.</p>
        ) : (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 space-y-4">
            <label className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Community
              <select
                value={activeCommunityId}
                onChange={(event) => { setSelectedCommunityId(event.target.value); setSelectedOwnerId(''); }}
                className="mt-1 w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-sm"
              >
                {groupedCommunities.map((community) => (
                  <option key={community.id} value={community.id}>{community.name}</option>
                ))}
              </select>
            </label>

            <div className="text-xs text-zinc-600 dark:text-zinc-300">
              <p className="font-semibold mb-1">Current Community Owners</p>
              {groupedCommunities.find((item) => item.id === activeCommunityId)?.owners.length ? (
                <ul className="space-y-1">
                  {groupedCommunities.find((item) => item.id === activeCommunityId)!.owners.map((owner) => (
                    <li key={owner.userId} className="flex items-center gap-2">
                      <Crown className="w-3.5 h-3.5 text-amber-500" />
                      {owner.name || owner.email || owner.userId}
                      {owner.email ? <span className="text-zinc-400">({owner.email})</span> : null}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-amber-600">No owner assigned yet.</p>}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <select
                value={selectedOwnerId}
                onChange={(event) => setSelectedOwnerId(event.target.value)}
                className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-sm"
                disabled={candidatesLoading}
              >
                <option value="">Select an active community member...</option>
                {(candidates ?? []).map((candidate) => (
                  <option key={candidate.userId} value={candidate.userId}>
                    {candidate.name || candidate.email || candidate.userId} {candidate.email ? `(${candidate.email})` : ''}
                  </option>
                ))}
              </select>
              <Button
                disabled={!selectedOwnerId || assignOwner.isPending || candidatesLoading}
                onClick={() => assignOwner.mutate({ communityId: activeCommunityId, userId: selectedOwnerId })}
              >
                {assignOwner.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserCheck className="w-4 h-4 mr-1.5" />}
                Appoint Owner
              </Button>
            </div>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-bold text-base text-zinc-900 dark:text-zinc-100">Pending community approvals</h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Choose the Community Owner as part of approval. Pending creators do not receive active owner permissions.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadAdminData()} disabled={isLoadingAdminData}>
            {isLoadingAdminData ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          </Button>
        </div>
        {isLoadingAdminData ? (
          <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin" /></div>
        ) : pendingCommunities.length === 0 ? (
          <p className="text-sm text-zinc-500 py-3">No communities are awaiting approval.</p>
        ) : pendingCommunities.map((item) => (
          <div key={item.community.id} className="rounded-xl border border-amber-200 dark:border-amber-900/60 p-4 space-y-3">
            <div>
              <p className="font-semibold text-sm text-zinc-900 dark:text-zinc-100">{item.community.name}</p>
              <p className="text-xs text-zinc-500">{item.community.description}</p>
              <p className="text-xs text-zinc-500 mt-1">Created by {item.creator?.name || item.creator?.email || 'Unknown user'}</p>
            </div>
            <select
              value={ownerSelections[item.community.id] || item.creator?.id || ''}
              onChange={(event) => setOwnerSelections((previous) => ({ ...previous, [item.community.id]: event.target.value }))}
              className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 text-sm"
            >
              <option value="">Select Community Owner...</option>
              {directoryUsers.map((person) => (
                <option key={person.id} value={person.id}>{person.name || person.email || person.id} {person.email ? `(${person.email})` : ''}</option>
              ))}
            </select>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void decideCommunity(item, true)} disabled={busyCommunityId === item.community.id}>
                {busyCommunityId === item.community.id ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Approve & appoint owner'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void decideCommunity(item, false)} disabled={busyCommunityId === item.community.id}>Reject</Button>
            </div>
          </div>
        ))}
      </section>

      {isSuperAdmin && (
        <section className="space-y-3">
          <div>
            <h2 className="font-bold text-base text-zinc-900 dark:text-zinc-100">Elevated Admin appointments</h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Only the configured Super Admin can appoint or revoke Elevated Admin access.</p>
          </div>
          {isLoadingAdminData ? (
            <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : (
            <div className="space-y-2">
              {directoryUsers.filter((person) => person.id !== user?.id && (person.role === 'user' || person.role === 'elevated_admin')).map((person) => (
                <div key={person.id} className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{person.name || 'Member'}</p>
                    <p className="text-xs text-zinc-500 truncate">{person.email} · {person.role}</p>
                  </div>
                  <Button
                    size="sm"
                    variant={person.role === 'elevated_admin' ? 'outline' : 'default'}
                    disabled={busyUserId === person.id}
                    onClick={() => void changeElevatedAdmin(person.id, person.role === 'elevated_admin' ? 'user' : 'elevated_admin')}
                  >
                    {busyUserId === person.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 mr-1" />}
                    {person.role === 'elevated_admin' ? 'Revoke' : 'Appoint'}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
