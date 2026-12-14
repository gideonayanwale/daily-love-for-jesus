import { Navigate } from 'react-router';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { canAccessAdminRoute } from './adminRouteAccess';

interface AdminRouteProps {
  children: React.ReactNode;
}

export default function AdminRoute({ children }: AdminRouteProps) {
  const { user, isAuthenticated, hasProfile, isSuperAdmin, isLoading, error } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center" role="status" aria-label="Checking administrator access">
        <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
      </div>
    );
  }

  if (!canAccessAdminRoute({ isAuthenticated, hasProfile, isSuperAdmin, hasError: !!error, role: user?.role })) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
