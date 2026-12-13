import { Navigate } from 'react-router';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';

interface AdminRouteProps {
  children: React.ReactNode;
}

const ADMIN_ROLES = ['admin', 'elevated_admin', 'superadmin'];

export default function AdminRoute({ children }: AdminRouteProps) {
  const { user, isAuthenticated, hasProfile, isLoading, error } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center" role="status" aria-label="Checking administrator access">
        <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
      </div>
    );
  }

  // Role authorization requires a verified application profile, not the
  // presentation-only user fallback created from a Supabase session.
  if (!isAuthenticated || !hasProfile || error || !user || !ADMIN_ROLES.includes(user.role)) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
