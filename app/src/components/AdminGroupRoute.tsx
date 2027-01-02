import type { ReactNode } from 'react';
import { Navigate } from 'react-router';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';

export default function AdminGroupRoute({ children }: { children: ReactNode }) {
  const { user, isAuthenticated, hasProfile, isSuperAdmin, isLoading, error } = useAuth();

  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center" role="status" aria-label="Checking group-management access">
        <Loader2 className="h-6 w-6 animate-spin text-amber-500" />
      </div>
    );
  }

  const allowed = isAuthenticated && hasProfile && !error &&
    (isSuperAdmin || user?.role === 'admin' || user?.role === 'elevated_admin');
  if (!allowed) return <Navigate to="/" replace />;

  return <>{children}</>;
}
