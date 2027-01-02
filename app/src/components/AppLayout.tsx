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
  MoreHorizontal,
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
  const { data: groupCreationCommunities } = trpc.community.listForGroupCreation.useQuery(undefined, {
    enabled: isAuthenticated,
    staleTime: 60_000,
  });
  const canManageTeachers = isSuperAdmin || user?.role === 'elevated_admin' || (myCommunities ?? []).some(
    (community) => community.role === 'COMMUNITY_OWNER' || community.role === 'COMMUNITY_ADMIN',
  );
  // The server-derived list includes platform admins and community owners/admins.
  const canCreateGroups = (groupCreationCommunities?.length ?? 0) > 0;
  const visibleNavItems = navItems.filter((item) => {
    if (['/community', '/settings', '/study-space', '/notifications', '/gathering', '/reading-journey'].includes(item.path)) return isAuthenticated;
    return true;
  });
  const [isMobileMoreOpen, setIsMobileMoreOpen] = useState(false);
  const primaryMobilePaths = ['/', '/bible', '/devotionals', '/hymns', '/community'];
  const primaryMobileNavItems = visibleNavItems.filter((item) => primaryMobilePaths.includes(item.path));
  const mobileMoreItems = [
    ...(user ? [{ path: '/dashboard', label: 'Dashboard', icon: LayoutDashboard }] : []),
    ...visibleNavItems.filter((item) => !primaryMobilePaths.includes(item.path)),
    ...(canCreateGroups ? [{ path: '/admin/groups', label: 'Group management', icon: Users }] : []),
    ...(canManageTeachers ? [{ path: '/admin/teachers', label: 'Sunday School', icon: GraduationCap }] : []),
    ...(canSeeAdminNavigation(isSuperAdmin, user?.role)
      ? [{ path: isSuperAdmin ? '/admin/overview' : '/admin/roles', label: 'Administration', icon: ShieldCheck }]
      : []),
    ...(canSeeAdminNavigation(isSuperAdmin, user?.role)
      ? [{ path: '/admin/devotionals', label: 'Devotional administration', icon: CalendarHeart }]
      : []),
    ...(!user ? [{ path: '/login', label: 'Sign in', icon: ShieldCheck }] : []),
  ];
  const isPrimaryMobileRoute = primaryMobileNavItems.some((item) =>
    item.path === '/' ? location.pathname === '/' : location.pathname.startsWith(item.path),
  );
  const isMobileMoreActive = !isPrimaryMobileRoute;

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
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-200">
      {/* Network Connectivity Ribbon */}
      {!isOnline && (
        <div className="sticky top-0 z-50 bg-rose-600 text-white px-4 py-1.5 flex items-center justify-center gap-2 text-xs font-medium shadow-sm">
          <WifiOff className="w-3.5 h-3.5" />
          <span>You are offline. Offline cache will serve saved scriptures & hymns.</span>
        </div>
      )}

      {/* Desktop / Tablet Top Navigation Header */}
      <header className="sticky top-0 z-40 bg-white/90 dark:bg-[#0c0c0f]/90 backdrop-blur-md border-b border-zinc-200 dark:border-zinc-800">
        <div className="mx-auto flex h-16 w-full max-w-screen-2xl items-center justify-between px-4 sm:px-6">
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
          <nav aria-label="Primary navigation" className="hidden min-w-0 items-center gap-0.5 xl:flex">
            {user && (
              <button
                onClick={() => navigate('/dashboard')}
                aria-label="Dashboard"
                title="Dashboard"
                className={`flex items-center gap-2 px-2 py-2 rounded-lg text-xs font-medium 2xl:px-3 2xl:text-sm transition-all duration-150 ${
                  location.pathname === '/dashboard'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                }`}
              >
                <LayoutDashboard className={`w-4 h-4 ${location.pathname === '/dashboard' ? 'stroke-[2.5px]' : 'stroke-2'}`} />
                <span className="hidden 2xl:inline">Dashboard</span>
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
                  aria-label={item.label}
                  title={item.label}
                  className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
                    isActive
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                  }`}
                >
                  <Icon className={`w-4 h-4 ${isActive ? 'stroke-[2.5px]' : 'stroke-2'}`} />
                  <span className="hidden 2xl:inline">{item.label}</span>
                </button>
              );
            })}
            {canManageTeachers && (
              <button
                onClick={() => navigate('/admin/teachers')}
                aria-label="Sunday School"
                title="Sunday School"
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
                  location.pathname === '/admin/teachers'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                }`}
              >
                <GraduationCap className="w-4 h-4" />
                <span className="hidden 2xl:inline">Sunday School</span>
              </button>
            )}
            {canCreateGroups && (
              <button
                onClick={() => navigate('/admin/groups')}
                aria-label="Group management"
                title="Group management"
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
                  location.pathname === '/admin/groups'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                }`}
              >
                <Users className="w-4 h-4" />
                <span className="hidden 2xl:inline">Groups</span>
              </button>
            )}
            {canSeeAdminNavigation(isSuperAdmin, user?.role) && !isSuperAdmin && (
              <button
                onClick={() => navigate('/admin/devotionals')}
                aria-label="Devotional administration"
                title="Devotional administration"
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-150 ${
                  location.pathname === '/admin/devotionals'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                }`}
              >
                <CalendarHeart className="w-4 h-4" />
                <span className="hidden 2xl:inline">Devotional Admin</span>
              </button>
            )}
            {canSeeAdminNavigation(isSuperAdmin, user?.role) && (
              <button
                onClick={() => navigate(isSuperAdmin ? '/admin/overview' : '/admin/roles')}
                aria-label="Administration"
                title="Administration"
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
      <main className="mx-auto w-full min-w-0 max-w-6xl flex-1 px-4 py-6 pb-24 sm:px-6 xl:pb-12">
        <Outlet />
      </main>

      {/* Responsive bottom navigation: five fixed slots, with secondary links in a vertical menu. */}
      <nav
        aria-label="Mobile navigation"
        className="safe-area-bottom fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200 bg-white/95 backdrop-blur-md dark:border-zinc-800 dark:bg-[#0c0c0f]/95 xl:hidden"
      >
        {isMobileMoreOpen && (
          <div
            id="mobile-more-menu"
            className="absolute bottom-full right-2 mb-2 max-h-[min(65vh,32rem)] w-[min(19rem,calc(100vw-1rem))] overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-2 shadow-xl dark:border-zinc-700 dark:bg-zinc-950"
          >
            {mobileMoreItems.map((item) => {
              const Icon = item.icon;
              const isActive = item.path === '/admin'
                ? location.pathname.startsWith('/admin')
                : item.path === '/'
                  ? location.pathname === '/'
                  : location.pathname.startsWith(item.path);
              return (
                <button
                  key={item.path}
                  type="button"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => {
                    setIsMobileMoreOpen(false);
                    navigate(item.path);
                  }}
                  className={`flex min-h-11 w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors ${
                    isActive
                      ? 'bg-amber-50 font-semibold text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                      : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 break-words">{item.label}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="grid w-full min-w-0 grid-cols-5 items-stretch gap-1 px-2 py-2">
          {primaryMobileNavItems.map((item) => {
            const isActive = item.path === '/'
              ? location.pathname === '/'
              : location.pathname.startsWith(item.path);
            const Icon = item.icon;
            const mobileLabel = item.path === '/devotionals'
              ? 'Devotional'
              : item.path === '/community'
                ? 'Groups'
                : item.label;
            return (
              <button
                key={item.path}
                type="button"
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
                title={item.label}
                onClick={() => {
                  setIsMobileMoreOpen(false);
                  navigate(item.path);
                }}
                className={`flex min-w-0 w-full flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 transition-colors ${
                  isActive
                    ? 'font-semibold text-amber-600 dark:text-amber-400'
                    : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                <Icon className={`h-5 w-5 shrink-0 transition-transform ${isActive ? 'scale-110 stroke-[2.5px]' : 'stroke-2'}`} aria-hidden="true" />
                <span className="max-w-full truncate text-center text-[10px] leading-4">{mobileLabel}</span>
              </button>
            );
          })}
          <button
            type="button"
            aria-label="More navigation options"
            aria-expanded={isMobileMoreOpen}
            aria-controls="mobile-more-menu"
            onClick={() => setIsMobileMoreOpen((open) => !open)}
            className={`flex min-w-0 w-full flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 transition-colors ${
              isMobileMoreActive || isMobileMoreOpen
                ? 'font-semibold text-amber-600 dark:text-amber-400'
                : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
            }`}
          >
            <MoreHorizontal className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span className="text-[10px] leading-4">More</span>
          </button>
        </div>
      </nav>
      <ExplorePanel userId={user?.id} userName={user?.name} userRole={user?.role} />
    </div>
  );
}
