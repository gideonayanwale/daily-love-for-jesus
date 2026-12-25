import { Outlet, useLocation, useNavigate, Link } from 'react-router';
import { useState, useEffect } from 'react';
import {
  Home, BookOpen, Music, CalendarHeart, Users, Settings, WifiOff, Sun, Moon, Heart,
  ShieldCheck, LayoutDashboard, BookMarked, Bell, GraduationCap,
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
  { path: '/settings', label: 'Settings', icon: Settings },
];

export default function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const isOnline = useOnlineStatus();
  const { user, isAuthenticated, isSuperAdmin, isLoading: authLoading } = useAuth();
  const { refetch: trackGuestPageView } = trpc.ping.useQuery(undefined, { enabled: false, retry: false });
  const { data: myCommunities } = trpc.community.myCommunities.useQuery(undefined, { enabled: isAuthenticated, staleTime: 60_000 });
  const canManageTeachers = (myCommunities ?? []).some(c => c.role === 'COMMUNITY_OWNER' || c.role === 'COMMUNITY_ADMIN');
  const visibleNavItems = navItems.filter(item => {
    if (['/community', '/settings', '/study-space', '/notifications'].includes(item.path)) return isAuthenticated;
    return true;
  });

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
    if (isDark) { root.classList.add('dark'); localStorage.setItem('theme', 'dark'); }
    else { root.classList.remove('dark'); localStorage.setItem('theme', 'light'); }
  }, [isDark]);

  useEffect(() => {
    if (!authLoading && !isAuthenticated) void trackGuestPageView().catch(() => {});
  }, [location.pathname, authLoading, isAuthenticated, trackGuestPageView]);

  if (location.pathname === '/login') return <Outlet />;

  const desktopLink = (path: string, label: string, Icon: typeof Home) => {
    const active = location.pathname === path || (path !== '/' && location.pathname.startsWith(path));
    return <button key={path} onClick={() => navigate(path)} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${active ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900'}`}><Icon className="h-4 w-4" /><span>{label}</span></button>;
  };
  const mobileLink = (path: string, label: string, Icon: typeof Home) => {
    const active = location.pathname === path || (path !== '/' && location.pathname.startsWith(path));
    return <button key={path} onClick={() => navigate(path)} className={`flex min-w-[58px] flex-col items-center gap-0.5 rounded-xl px-2 py-1 ${active ? 'font-semibold text-amber-600 dark:text-amber-400' : 'text-zinc-500 dark:text-zinc-400'}`}><Icon className="h-5 w-5" /><span className="text-[10px] tracking-tight">{label}</span></button>;
  };

  return (
    <div className="flex min-h-screen flex-col bg-zinc-50 font-sans text-zinc-900 transition-colors duration-200 dark:bg-[#09090b] dark:text-zinc-100">
      {!isOnline && <div className="sticky top-0 z-50 flex items-center justify-center gap-2 bg-rose-600 px-4 py-1.5 text-xs font-medium text-white shadow-sm"><WifiOff className="h-3.5 w-3.5" /><span>You are offline. Offline cache will serve saved scriptures & hymns.</span></div>}
      <header className="sticky top-0 z-40 border-b border-zinc-200 bg-white/90 backdrop-blur-md dark:border-zinc-800 dark:bg-[#0c0c0f]/90">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/" className="group flex items-center gap-3"><div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 text-white shadow-md"><Heart className="h-5 w-5 fill-white/20" /></div><div><div className="flex items-center gap-1.5"><span className="text-base font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">Daily Love For Jesus</span><span className="hidden rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 sm:inline-block">LFCI</span></div><p className="hidden text-[11px] leading-none text-zinc-400 dark:text-zinc-500 sm:block">Love Fellowship Christian International</p></div></Link>
          <nav className="hidden items-center gap-1 md:flex">
            {user && desktopLink('/dashboard', 'Dashboard', LayoutDashboard)}
            {visibleNavItems.map(item => desktopLink(item.path, item.label, item.icon))}
            {canManageTeachers && desktopLink('/admin/teachers', 'Sunday School', GraduationCap)}
            {canSeeAdminNavigation(isSuperAdmin, user?.role) && desktopLink(isSuperAdmin ? '/admin/overview' : '/admin/devotionals', 'Admin', ShieldCheck)}
          </nav>
          <div className="flex items-center gap-2">
            <button onClick={() => setIsDark(v => !v)} aria-label="Toggle dark mode" className="rounded-lg border border-zinc-200 p-2 text-zinc-500 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900">{isDark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}</button>
            {user ? <button onClick={() => navigate('/dashboard')} className="flex items-center gap-2 rounded-lg border border-zinc-200 p-1.5 text-xs font-semibold dark:border-zinc-800 sm:px-3 sm:py-1.5"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-500 text-[11px] font-bold text-slate-950">{user.name ? user.name[0].toUpperCase() : 'U'}</span><span className="hidden max-w-[100px] truncate sm:inline-block">{user.name || 'Account'}</span></button> : <Link to="/login" className="inline-flex min-h-10 items-center justify-center rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950">Sign In</Link>}
          </div>
        </div>
      </header>
      <AnalyticsConsentBanner visible={!authLoading && !isAuthenticated} />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-24 sm:px-6 md:pb-12"><Outlet /></main>
      <nav className="safe-area-bottom fixed bottom-0 left-0 right-0 z-40 overflow-x-auto border-t border-zinc-200 bg-white/95 backdrop-blur-md dark:border-zinc-800 dark:bg-[#0c0c0f]/95 md:hidden"><div className="flex min-w-max items-center justify-start gap-1 px-2 py-2">
        {user && mobileLink('/dashboard', 'Dashboard', LayoutDashboard)}
        {visibleNavItems.map(item => mobileLink(item.path, item.label, item.icon))}
        {canManageTeachers && mobileLink('/admin/teachers', 'Sunday School', GraduationCap)}
        {canSeeAdminNavigation(isSuperAdmin, user?.role) && mobileLink(isSuperAdmin ? '/admin/overview' : '/admin/devotionals', 'Admin', ShieldCheck)}
      </div></nav>
      <ExplorePanel userId={user?.id} userName={user?.name} userRole={user?.role} />
    </div>
  );
}
