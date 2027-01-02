import { Navigate } from 'react-router';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';
import { canAccessGroupManagement } from './adminRouteAccess';

export default function AdminGroupRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, hasProfile, isLoading, error } = useAuth();
  const { data: allowedCommunities, isLoading: permissionsLoading, isError } =
    trpc.community.listForGroupCreation.useQuery(undefined, {
      enabled: isAuthenticated && hasProfile && !error,
      staleTime: 60_000,
      retry: 1,
    });

  if (isLoading || (isAuthenticated && hasProfile && !error && permissionsLoading)) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center" role="status" aria-label="Checking group-management access">
        <Loader2 className="h-6 w-6 animate-spin text-amber-500" />
      </div>
    );
  }

  const allowed = canAccessGroupManagement({
    isAuthenticated,
    hasProfile,
    hasError: Boolean(error) || isError,
    hasGroupCreationAccess: (allowedCommunities?.length ?? 0) > 0,
  });
  if (!allowed) return <Navigate to="/" replace />;

  return <>{children}</>;
}
