import { Outlet, useLocation, useNavigate, Link } from 'react-router';
import { useState, useEffect } from 'react';
import {
  Home,
  BookOpen,
  Music,
  CalendarHeart,
  Users,
  MessageSquare,
  BookMarked,
  Settings,
  WifiOff,
  Sun,
  Moon,
  Heart,
  ShieldCheck,
  LayoutDashboard,
  GraduationCap,
  Bell,
} from 'lucide-react';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useAuth } from '@/hooks/useAuth';
import { canSeeAdminNavigation } from './adminRouteAccess';
import ExplorePanel from './ExplorePanel';
import AnalyticsConsentBanner from './AnalyticsConsentBanner';
import { trpc } from '@/providers/trpc';

const navItems = [
  { path: '/', label: 'Today', icon: Home },
  { path: '/bible', label: 'Bible', icon: BookOpen },
  { path: '/devotionals', label: 'Devotionals', icon: CalendarHeart },
  { path: '/hymns', label: 'Hymns', icon: Music },
  { path: '/community', label: 'Community', icon: Users },
  { path: '/study-space', label: 'My Study', icon: BookMarked },
  { path: '/notifications', label: 'Alerts', icon: Bell },
  { path: '/gathering', label: 'The Gathering', icon: MessageSquare },
  { path: '/reading-journey', label: 'Reading Journey', icon: BookMarked },
  { path: '/settings', label: 'Settings', icon: Settings },
];

export default function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const isOnline = useOnlineStatus();
  const { user, isAuthenticated, isSuperAdmin, isLoading: authLoading } = useAuth();
  const { refetch: trackGuestPageView } = trpc.ping.useQuery(undefined, { enabled: false, retry: false });
  const { data: myCommunities } = trpc.community.myCommunities.useQuery(undefined, {
    enabled: isAuthenticated,
    staleTime: 60_000,
  });
  const canManageTeachers = (myCommunities ?? []).some(
    (community) => community.role === 'COMMUNITY_OWNER' || community.role === 'COMMUNITY_ADMIN',
  );
  const visibleNavItems = navItems.filter((item) => {
    if (['/community', '/settings', '/study-space', '/notifications', '/gathering', '/reading-journey'].includes(item.path)) return isAuthenticated;
    return true;
  });

  // Dark mode state synced with DOM and localStorage
  const [isDark, setIsDark] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('theme');
      if (saved) return saved === 'dark';
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  });

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDark]);

  const toggleTheme = () => setIsDark((prev) => !prev);

  // Explicit page-view ping lets static public pages (such as Community overview)
  // participate in consented anonymous analytics without exposing private data.
  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      void trackGuestPageView().catch(() => {
        // Analytics must never block public reading or navigation.
      });
    }
  }, [location.pathname, authLoading, isAuthenticated, trackGuestPageView]);

  // Hide chrome on login page
  if (location.pathname === '/login') {
    return <Outlet />;
  }

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-200">
      {/* Network Connectivity Ribbon */}
      {!isOnline && (
        <div className="sticky top-0 z-50 bg-rose-600 text-white px-4 py-1.5 flex items-center justify-center gap-2 text-xs font-medium shadow-sm">
          <WifiOff className="w-3.5 h-3.5" />
          <span>You are offline. Offline cache will serve saved scriptures & hymns.</span>
        </div>
      )}

      {/* Desktop / Tablet Top Navigation Header */}
      <header className="sticky top-0 z-40 bg-white/90 dark:bg-[#0c0c0f]/90 backdrop-blur-md border-b border-zinc-200 dark:border-zinc-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          {/* Logo & Ministry Brand */}
          <Link
            to="/"
            className="flex items-center gap-3 group transition-transform active:scale-95"
          >
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 flex items-center justify-center text-white shadow-md shadow-amber-500/20 group-hover:shadow-amber-500/30 transition-shadow">
              <Heart className="w-5 h-5 fill-white/20 stroke-[2.2px]" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 text-base">
                  Daily Love For Jesus
                </span>
                <span className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 rounded-md">
                  LFCI
                </span>
              </div>
              <p className="text-[11px] text-zinc-400 dark:text-zinc-500 leading-none hidden sm:block">
                Love Fellowship Christian International
              </p>
            </div>
          </Link>

          {/* Desktop Navigation Links */}
          <nav className="hidden md:flex items-center gap-1">
            {user && (
              <button
                onClick={() => navigate('/dashboard')}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
                  location.pathname === '/dashboard'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                }`}
              >
                <LayoutDashboard className={`w-4 h-4 ${location.pathname === '/dashboard' ? 'stroke-[2.5px]' : 'stroke-2'}`} />
                <span>Dashboard</span>
              </button>
            )}
            {visibleNavItems.map((item) => {
              const isActive =
                item.path === '/'
                  ? location.pathname === '/'
                  : location.pathname.startsWith(item.path);
              const Icon = item.icon;

              return (
                <button
                  key={item.path}
                  onClick={() => navigate(item.path)}
                  className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
                    isActive
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                  }`}
                >
                  <Icon className={`w-4 h-4 ${isActive ? 'stroke-[2.5px]' : 'stroke-2'}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
            {canManageTeachers && (
              <button
                onClick={() => navigate('/admin/teachers')}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
                  location.pathname === '/admin/teachers'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                }`}
              >
                <GraduationCap className="w-4 h-4" />
                <span>Sunday School</span>
              </button>
            )}
            {canSeeAdminNavigation(isSuperAdmin, user?.role) && (
              <button
                onClick={() => navigate(isSuperAdmin ? '/admin/overview' : '/admin/devotionals')}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
                  location.pathname.startsWith('/admin')
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                }`}
              >
                <ShieldCheck className={`w-4 h-4 ${location.pathname.startsWith('/admin') ? 'stroke-[2.5px]' : 'stroke-2'}`} />
                <span>Admin</span>
              </button>
            )}
          </nav>

          {/* Right Header Actions: Explore navigation, theme and profile */}
          <div className="flex items-center gap-2">
            {/* Theme Toggle Button */}
            <button
              onClick={toggleTheme}
              aria-label="Toggle dark mode"
              className="p-2 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 transition-colors"
            >
              {isDark ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4 text-zinc-600" />
              )}
            </button>

            {/* Profile or Login */}
            {user ? (
              <button
                onClick={() => navigate('/dashboard')}
                className="flex items-center gap-2 p-1.5 sm:px-3 sm:py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-900 text-xs font-semibold"
              >
                <div className="w-6 h-6 rounded-full bg-amber-500 text-slate-950 flex items-center justify-center font-bold text-[11px]">
                  {user.name ? user.name[0].toUpperCase() : 'U'}
                </div>
                <span className="hidden sm:inline-block max-w-[100px] truncate">
                  {user.name || 'Account'}
                </span>
              </button>
            ) : (
              <Link
                to="/login"
                aria-label="Sign in or create an account"
                className="inline-flex min-h-10 items-center justify-center rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-sm transition-colors hover:bg-amber-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2"
              >
                Sign In
              </Link>
            )}
          </div>
        </div>
      </header>

      <AnalyticsConsentBanner visible={!authLoading && !isAuthenticated} />

      {/* Main Content Area */}
      <main className="flex-1 max-w-6xl mx-auto w-full px-4 sm:px-6 py-6 pb-24 md:pb-12">
        <Outlet />
      </main>

      {/* Mobile Bottom Navigation Bar (md:hidden) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 overflow-x-auto bg-white/95 dark:bg-[#0c0c0f]/95 backdrop-blur-md border-t border-zinc-200 dark:border-zinc-800 z-40 safe-area-bottom">
        <div className="flex min-w-max items-center justify-start gap-1 px-2 py-2">
          {user && (
            <button
              onClick={() => navigate('/dashboard')}
              className={`flex min-w-[58px] flex-col items-center gap-0.5 px-2 py-1 rounded-xl transition-all duration-150 ${
                location.pathname === '/dashboard'
                  ? 'text-amber-600 dark:text-amber-400 font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
              }`}
            >
              <LayoutDashboard
                className={`w-5 h-5 transition-transform ${
                  location.pathname === '/dashboard' ? 'scale-110 stroke-[2.5px]' : 'stroke-2'
                }`}
              />
              <span className="text-[10px] tracking-tight">Dashboard</span>
            </button>
          )}
          {visibleNavItems.map((item) => {
            const isActive =
              item.path === '/'
                ? location.pathname === '/'
                : location.pathname.startsWith(item.path);
            const Icon = item.icon;

            return (
              <button
                key={item.path}
                onClick={() => navigate(item.path)}
                className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl transition-all duration-150 ${
                  isActive
                    ? 'text-amber-600 dark:text-amber-400 font-semibold'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                <Icon
                  className={`w-5 h-5 transition-transform ${
                    isActive ? 'scale-110 stroke-[2.5px]' : 'stroke-2'
                  }`}
                />
                <span className="text-[10px] tracking-tight">{item.label}</span>
              </button>
            );
          })}
          {canManageTeachers && (
            <button
              onClick={() => navigate('/admin/teachers')}
              className={`flex min-w-[58px] flex-col items-center gap-0.5 px-2 py-1 rounded-xl transition-all duration-150 ${
                location.pathname === '/admin/teachers'
                  ? 'text-amber-600 dark:text-amber-400 font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
              }`}
            >
              <GraduationCap className="w-5 h-5" />
              <span className="text-[10px] tracking-tight">Sunday School</span>
            </button>
          )}
          {canSeeAdminNavigation(isSuperAdmin, user?.role) && (
            <button
              onClick={() => navigate(isSuperAdmin ? '/admin/overview' : '/admin/devotionals')}
              className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl transition-all duration-150 ${
                location.pathname.startsWith('/admin')
                  ? 'text-amber-600 dark:text-amber-400 font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
              }`}
            >
              <ShieldCheck
                className={`w-5 h-5 transition-transform ${
                  location.pathname.startsWith('/admin') ? 'scale-110 stroke-[2.5px]' : 'stroke-2'
                }`}
              />
              <span className="text-[10px] tracking-tight">Admin</span>
            </button>
          )}
        </div>
      </nav>
      <ExplorePanel userId={user?.id} userName={user?.name} userRole={user?.role} />
    </div>
  );
}
