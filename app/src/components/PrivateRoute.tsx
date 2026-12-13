import { useAuth } from '@/hooks/useAuth';
import { Navigate } from 'react-router';
import { Loader2 } from 'lucide-react';

export default function PrivateRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, hasProfile, isLoading, error } = useAuth();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]" role="status" aria-label="Checking access">
        <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
      </div>
    );
  }

  // A Supabase session alone is insufficient: the application profile must
  // load successfully before private content can be rendered.
  if (!isAuthenticated || !hasProfile || error) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
