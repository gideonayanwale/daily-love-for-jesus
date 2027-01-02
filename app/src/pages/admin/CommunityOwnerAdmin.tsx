import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { getSupabaseAccessToken } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Loader2, Crown, ShieldCheck, UserCheck, RefreshCw, Users, Search, ArrowLeftRight } from 'lucide-react';
import { useDatabaseRealtimeRefresh } from '@/hooks/useDatabaseRealtimeRefresh';

type DirectoryUser = {
  id: string;
  name: string | null;
  email: string | null;
  avatar?: string | null;
  phone?: string | null;
  whatsappNumber?: string | null;
  role: string;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  lastSignInAt?: Date | string | null;
  communityCount?: number;
  groupCount?: number;
  communities?: Array<{ id: string; name: string; role: string; joinedAt: Date | string }>;
  groups?: Array<{ id: number; name: string; category: string; role: string; joinedAt: Date | string }>;
};

function formatDirectoryDate(value?: Date | string | null): string {
  if (!value) return 'Not recorded';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not recorded' : date.toLocaleString();
}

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
  const navigate = useNavigate();
  const { user, isSuperAdmin } = useAuth();
  const [selectedCommunityId, setSelectedCommunityId] = useState('');
  const [selectedOwnerId, setSelectedOwnerId] = useState('');
  const [pendingCommunities, setPendingCommunities] = useState<PendingCommunity[]>([]);
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUser[]>([]);
  const [ownerSelections, setOwnerSelections] = useState<Record<string, string>>({});
  const [isLoadingAdminData, setIsLoadingAdminData] = useState(false);
  const [busyCommunityId, setBusyCommunityId] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [directorySearch, setDirectorySearch] = useState('');
  const [roleDrafts, setRoleDrafts] = useState<Record<string, 'user' | 'admin' | 'elevated_admin'>>({});
  const [selectedSuccessorId, setSelectedSuccessorId] = useState('');
  const [isTransferringSuperAdmin, setIsTransferringSuperAdmin] = useState(false);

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

  const filteredDirectoryUsers = useMemo(() => {
    const term = directorySearch.trim().toLowerCase();
    if (!term) return directoryUsers;
    return directoryUsers.filter((person) => [
      person.name, person.email, person.phone, person.whatsappNumber, person.role,
      ...(person.communities ?? []).map((community) => community.name),
      ...(person.groups ?? []).map((group) => group.name),
    ].some((value) => String(value ?? '').toLowerCase().includes(term)));
  }, [directoryUsers, directorySearch]);

  const changePlatformRole = async (
    targetUserId: string,
    targetRole: 'admin' | 'elevated_admin' | 'user',
  ) => {
    setBusyUserId(targetUserId);
    try {
      const response = await fetch('/api/admin/elevate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ targetUserId, targetRole }),
      });
      await readApiResponse<{ success?: boolean }>(response);
      const label = targetRole === 'elevated_admin'
        ? 'Elevated Admin'
        : targetRole === 'admin' ? 'Admin' : 'ordinary User';
      toast.success(`Platform role updated to ${label}.`);
      setRoleDrafts((previous) => ({ ...previous, [targetUserId]: targetRole }));
      await loadAdminData();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Platform role change failed.');
    } finally {
      setBusyUserId(null);
    }
  };

  const transferSuperAdmin = async () => {
    const successor = directoryUsers.find((person) => person.id === selectedSuccessorId);
    if (!successor || successor.role !== 'elevated_admin') {
      toast.error('Choose an existing Elevated Admin first.');
      return;
    }
    const name = successor.name || successor.email || 'the selected Elevated Admin';
    if (!window.confirm(`Transfer Super Admin authority to ${name}? Your account will remain an Elevated Admin.`)) return;
    setIsTransferringSuperAdmin(true);
    try {
      const response = await fetch('/api/admin/super-admin/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ targetUserId: successor.id }),
      });
      await readApiResponse<{ success?: boolean; message?: string }>(response);
      toast.success('Super Admin authority transferred. Your account is now an Elevated Admin.');
      setSelectedSuccessorId('');
      await Promise.all([loadAdminData(), utils.auth.me.invalidate()]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Super Admin transfer failed.');
    } finally {
      setIsTransferringSuperAdmin(false);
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

      <section className="space-y-3 rounded-2xl border border-zinc-200 dark:border-zinc-800 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-bold text-base text-zinc-900 dark:text-zinc-100">Group management</h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Create a working group inside an approved community. Community-level permissions are checked when the group is saved.</p>
          </div>
          <Button onClick={() => navigate('/community?createGroup=1')}>
            <Users className="mr-2 h-4 w-4" /> Create a group
          </Button>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="font-bold text-base text-zinc-900 dark:text-zinc-100">All users and administrators</h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Account contact details, sign-in history, community roles and previously joined groups.</p>
          </div>
          <div className="relative w-full sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
            <input
              value={directorySearch}
              onChange={(event) => setDirectorySearch(event.target.value)}
              placeholder="Search people, roles or groups"
              className="min-h-11 w-full rounded-xl border border-zinc-200 bg-white pl-9 pr-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
          </div>
        </div>
        {isLoadingAdminData ? (
          <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin" /></div>
        ) : filteredDirectoryUsers.length === 0 ? (
          <p className="rounded-xl border border-dashed border-zinc-300 p-5 text-sm text-zinc-500 dark:border-zinc-700">No accounts match this search.</p>
        ) : (
          <div className="grid min-w-0 gap-3 lg:grid-cols-2">
            {filteredDirectoryUsers.map((person) => (
              <article key={person.id} className="min-w-0 space-y-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
                <div className="flex min-w-0 items-start gap-3">
                  {person.avatar ? (
                    <img src={person.avatar} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
                  ) : (
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-sm font-bold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {(person.name || person.email || 'U').slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-semibold text-zinc-900 dark:text-zinc-100">{person.name || 'Unnamed account'}</p>
                    <p className="break-all text-xs text-zinc-500">{person.email || 'No email recorded'}</p>
                    <span className="mt-1 inline-flex rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">{person.role.replace('_', ' ')}</span>
                  </div>
                </div>
                <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
                  <div className="min-w-0"><dt className="text-zinc-500">Phone</dt><dd className="break-all text-zinc-800 dark:text-zinc-200">{person.phone || 'Not supplied'}</dd></div>
                  <div className="min-w-0"><dt className="text-zinc-500">WhatsApp</dt><dd className="break-all text-zinc-800 dark:text-zinc-200">{person.whatsappNumber || 'Not supplied'}</dd></div>
                  <div className="min-w-0"><dt className="text-zinc-500">Joined</dt><dd className="break-words text-zinc-800 dark:text-zinc-200">{formatDirectoryDate(person.createdAt)}</dd></div>
                  <div className="min-w-0"><dt className="text-zinc-500">Last sign-in</dt><dd className="break-words text-zinc-800 dark:text-zinc-200">{formatDirectoryDate(person.lastSignInAt)}</dd></div>
                  <div className="min-w-0"><dt className="text-zinc-500">Communities</dt><dd className="text-zinc-800 dark:text-zinc-200">{person.communityCount ?? person.communities?.length ?? 0}</dd></div>
                  <div className="min-w-0"><dt className="text-zinc-500">Groups</dt><dd className="text-zinc-800 dark:text-zinc-200">{person.groupCount ?? person.groups?.length ?? 0}</dd></div>
                </dl>
                {(person.communities?.length ?? 0) > 0 && (
                  <div className="space-y-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Community memberships</p>
                    <div className="flex flex-wrap gap-1.5">
                      {person.communities!.map((community) => (
                        <span key={community.id} className="max-w-full break-words rounded-lg bg-violet-50 px-2 py-1 text-[11px] text-violet-800 dark:bg-violet-950/40 dark:text-violet-200">
                          {community.name} · {community.role.replace('_', ' ')}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {(person.groups?.length ?? 0) > 0 && (
                  <div className="space-y-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Joined groups</p>
                    <div className="flex flex-wrap gap-1.5">
                      {person.groups!.map((group) => (
                        <span key={group.id} className="max-w-full break-words rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                          {group.name} · {group.role}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {isSuperAdmin && person.id !== user?.id && (
                  <div className="flex flex-col gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800 sm:flex-row">
                    <select
                      aria-label={`Platform role for ${person.name || person.email || person.id}`}
                      value={roleDrafts[person.id] ?? (['admin', 'elevated_admin'].includes(person.role) ? person.role as 'admin' | 'elevated_admin' : 'user')}
                      onChange={(event) => setRoleDrafts((previous) => ({ ...previous, [person.id]: event.target.value as 'user' | 'admin' | 'elevated_admin' }))}
                      className="min-h-10 min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                    >
                      <option value="user">Ordinary User</option>
                      <option value="admin">Admin</option>
                      <option value="elevated_admin">Elevated Admin</option>
                    </select>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyUserId === person.id || (roleDrafts[person.id] ?? (['admin', 'elevated_admin'].includes(person.role) ? person.role : 'user')) === person.role}
                      onClick={() => void changePlatformRole(person.id, roleDrafts[person.id] ?? (person.role === 'admin' || person.role === 'elevated_admin' ? person.role : 'user'))}
                    >
                      {busyUserId === person.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-1 h-4 w-4" />}
                      Save role
                    </Button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {isSuperAdmin && (
        <>
          <section className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/50 p-4 dark:border-amber-900/60 dark:bg-amber-950/10">
            <div>
              <h2 className="font-bold text-base text-zinc-900 dark:text-zinc-100">Transfer Super Admin authority</h2>
              <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">Select an existing Elevated Admin. The handover is recorded in the account database; your current account becomes an Elevated Admin and the selected person becomes the sole Super Admin.</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                value={selectedSuccessorId}
                onChange={(event) => setSelectedSuccessorId(event.target.value)}
                className="min-h-11 min-w-0 flex-1 rounded-xl border border-zinc-200 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              >
                <option value="">Choose an Elevated Admin...</option>
                {directoryUsers.filter((person) => person.role === 'elevated_admin' && person.id !== user?.id).map((person) => (
                  <option key={person.id} value={person.id}>{person.name || person.email || person.id}</option>
                ))}
              </select>
              <Button
                variant="destructive"
                disabled={!selectedSuccessorId || isTransferringSuperAdmin}
                onClick={() => void transferSuperAdmin()}
              >
                {isTransferringSuperAdmin ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowLeftRight className="mr-2 h-4 w-4" />}
                Transfer authority
              </Button>
            </div>
            {directoryUsers.every((person) => person.role !== 'elevated_admin' || person.id === user?.id) && (
              <p className="text-xs text-amber-800 dark:text-amber-300">No successor is available yet. Appoint an Elevated Admin in the directory first.</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
