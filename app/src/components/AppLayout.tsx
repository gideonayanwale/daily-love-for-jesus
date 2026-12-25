import { Outlet, useLocation, useNavigate, Link } from 'react-router';
import { useState, useEffect } from 'react';
import {
  Home, BookOpen, Music, CalendarHeart, Users, Settings, WifiOff, Sun, Moon, Heart,
  ShieldCheck, LayoutDashboard, BookMarked, Bell,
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
  const visibleNavItems = navItems.filter((item) => {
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
    if (isDark) {
      root.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDark]);

  const toggleTheme = () => setIsDark((prev) => !prev);

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      void trackGuestPageView().catch(() => {});
    }
  }, [location.pathname, authLoading, isAuthenticated, trackGuestPageView]);

  if (location.pathname === '/login') return <Outlet />;

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-[#09090b] text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-200">
      {!isOnline && <div className="sticky top-0 z-50 bg-rose-600 text-white px-4 py-1.5 flex items-center justify-center gap-2 text-xs font-medium shadow-sm"><WifiOff className="w-3.5 h-3.5" /><span>You are offline. Offline cache will serve saved scriptures & hymns.</span></div>}
      <header className="sticky top-0 z-40 bg-white/90 dark:bg-[#0c0c0f]/90 backdrop-blur-md border-b border-zinc-200 dark:border-zinc-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-3 group transition-transform active:scale-95">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 flex items-center justify-center text-white shadow-md shadow-amber-500/20"><Heart className="w-5 h-5 fill-white/20 stroke-[2.2px]" /></div>
            <div><div className="flex items-center gap-1.5"><span className="font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 text-base">Daily Love For Jesus</span><span className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 rounded-md">LFCI</span></div><p className="text-[11px] text-zinc-400 dark:text-zinc-500 leading-none hidden sm:block">Love Fellowship Christian International</p></div>
          </Link>
          <nav className="hidden md:flex items-center gap-1">
            {user && <button onClick={() => navigate('/dashboard')} className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition-colors ${location.pathname === '/dashboard' ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400' : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900'}`}><LayoutDashboard className="w-4 h-4" /><span>Dashboard</span></button>}
            {visibleNavItems.map(item => { const Icon = item.icon; const active = item.path === '/' ? location.pathname === '/' : location.pathname.startsWith(item.path); return <button key={item.path} onClick={() => navigate(item.path)} className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${active ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400' : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900'}`}><Icon className="w-4 h-4" /><span>{item.label}</span></button>; })}
            {canSeeAdminNavigation(isSuperAdmin, user?.role) && <button onClick={() => navigate('/admin/devotionals')} className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${location.pathname.startsWith('/admin') ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400' : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900'}`}><ShieldCheck className="w-4 h-4" /><span>Admin</span></button>}
          </nav>
          <div className="flex items-center gap-2">
            <button onClick={toggleTheme} aria-label="Toggle dark mode" className="p-2 rounded-lg text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 transition-colors">{isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-zinc-600" />}</button>
            {user ? <button onClick={() => navigate('/dashboard')} className="flex items-center gap-2 p-1.5 sm:px-3 sm:py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-900 text-xs font-semibold"><div className="w-6 h-6 rounded-full bg-amber-500 text-slate-950 flex items-center justify-center font-bold text-[11px]">{user.name ? user.name[0].toUpperCase() : 'U'}</div><span className="hidden sm:inline-block max-w-[100px] truncate">{user.name || 'Account'}</span></button> : <Link to="/login" aria-label="Sign in or create an account" className="inline-flex min-h-10 items-center justify-center rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-sm transition-colors hover:bg-amber-600">Sign In</Link>}
          </div>
        </div>
      </header>
      <AnalyticsConsentBanner visible={!authLoading && !isAuthenticated} />
      <main className="flex-1 max-w-6xl mx-auto w-full px-4 sm:px-6 py-6 pb-24 md:pb-12"><Outlet /></main>
      <nav className="md:hidden fixed bottom-0 left-0 right-0 overflow-x-auto bg-white/95 dark:bg-[#0c0c0f]/95 backdrop-blur-md border-t border-zinc-200 dark:border-zinc-800 z-40 safe-area-bottom">
        <div className="flex min-w-max items-center justify-start gap-1 px-2 py-2">
          {user && <button onClick={() => navigate('/dashboard')} className={`flex min-w-[58px] flex-col items-center gap-0.5 px-2 py-1 rounded-xl ${location.pathname === '/dashboard' ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-zinc-500 dark:text-zinc-400'}`}><LayoutDashboard className="w-5 h-5" /><span className="text-[10px]">Dashboard</span></button>}
          {visibleNavItems.map(item => { const Icon = item.icon; const active = item.path === '/' ? location.pathname === '/' : location.pathname.startsWith(item.path); return <button key={item.path} onClick={() => navigate(item.path)} className={`flex min-w-[58px] flex-col items-center gap-0.5 px-2 py-1 rounded-xl ${active ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-zinc-500 dark:text-zinc-400'}`}><Icon className="w-5 h-5" /><span className="text-[10px] tracking-tight">{item.label}</span></button>; })}
          {canSeeAdminNavigation(isSuperAdmin, user?.role) && <button onClick={() => navigate('/admin/devotionals')} className="flex min-w-[58px] flex-col items-center gap-0.5 px-2 py-1 rounded-xl text-zinc-500 dark:text-zinc-400"><ShieldCheck className="w-5 h-5" /><span className="text-[10px]">Admin</span></button>}
        </div>
      </nav>
      <ExplorePanel userId={user?.id} userName={user?.name} userRole={user?.role} />
    </div>
  );
}
