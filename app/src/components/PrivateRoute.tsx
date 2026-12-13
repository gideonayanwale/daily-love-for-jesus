import { useAuth } from '@/hooks/useAuth';
import { Navigate } from 'react-router';
import { Loader2 } from 'lucide-react';

export default function PrivateRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, error } = useAuth();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]" role="status" aria-label="Checking access">
        <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
      </div>
    );
  }

  // Fail closed: a valid session and a successfully loaded profile are both
  // required before rendering private content. Never expose a protected page
  // while the account/profile API is unavailable.
  if (!isAuthenticated || error) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
