import { useState, useEffect, useCallback } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useAuth } from '@/hooks/useAuth'
import { useDatabaseRealtimeRefresh } from '@/hooks/useDatabaseRealtimeRefresh'
import { trpc } from '@/providers/trpc'
import {
  Users,
  KeyRound,
  GraduationCap,
  Megaphone,
  BookOpen,
  Flame,
  CheckCircle2,
  Calendar,
  Send,
  Download,
  Bell,
  Check,
  FileSpreadsheet,
  MessageSquare,
} from 'lucide-react'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { CommunityChat } from '@/components/CommunityChat'
import { getSupabaseAccessToken } from '@/lib/supabase'

/** Reads the current Supabase-managed session token for authenticated REST calls. */
async function getAuthHeader(): Promise<Record<string, string>> {
  const token = await getSupabaseAccessToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

type RosterStudent = {
  userId: string
  name: string
  currentStreakDays: number
  totalChaptersRead: number
}

type RosterResponse = {
  students?: RosterStudent[]
  error?: string
}

type WeeklyReportStudent = {
  userId: string
  name: string | null
  chaptersReadThisWeek: number
  timeSpentMinutes: number
}

type WeeklyReport = {
  csvExport?: string
  metrics?: {
    readingCompletionRate?: number
    totalChaptersCompleted?: number
    chaptersTrendPercent?: number
  }
  students?: WeeklyReportStudent[]
  error?: string
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}


export default function Community() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { user, isSuperAdmin, isAuthenticated, isLoading: authLoading } = useAuth()
  const [inviteCode, setInviteCode] = useState('')
  const [userWhatsApp, setUserWhatsApp] = useState(() => {
    try {
      return localStorage.getItem('user_whatsapp_number') || ''
    } catch {
      return ''
    }
  })
  const [isJoining, setIsJoining] = useState(false)
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null)
  const [showCreateGroup, setShowCreateGroup] = useState(() => searchParams.get('createGroup') === '1')
  const [newGroupName, setNewGroupName] = useState('')
  const [newGroupDescription, setNewGroupDescription] = useState('')
  const [newGroupCategory, setNewGroupCategory] = useState('General Fellowship')
  const [newGroupCommunityId, setNewGroupCommunityId] = useState('')
  const [newGroupPrivacy, setNewGroupPrivacy] = useState<'public' | 'private' | 'hidden'>('public')
  const [newGroupAdminsOnly, setNewGroupAdminsOnly] = useState(false)
  const [teacherTab, setTeacherTab] = useState<'overview' | 'chat' | 'roster' | 'attendance' | 'report'>('overview')

  // Announcement composer state
  const [announcementTitle, setAnnouncementTitle] = useState('')
  const [announcementBody, setAnnouncementBody] = useState('')
  const [priority, setPriority] = useState<'normal' | 'high' | 'urgent'>('normal')
  const [isPosting, setIsPosting] = useState(false)

  // Roster, Attendance, Guests & Report States
  const [roster, setRoster] = useState<RosterStudent[]>([])
  const [isRosterLoading, setIsRosterLoading] = useState(false)
  const [attendanceRecordsState, setAttendanceRecordsState] = useState<Record<string, 'present' | 'absent' | 'excused' | 'late'>>({})
  const [guestList, setGuestList] = useState<Array<{ id: string; name: string; phone?: string; status: 'present' | 'absent' | 'excused' | 'late' }>>([])
  const [newGuestName, setNewGuestName] = useState('')
  const [newGuestPhone, setNewGuestPhone] = useState('')
  const [isSavingAttendance, setIsSavingAttendance] = useState(false)
  const [weeklyReport, setWeeklyReport] = useState<WeeklyReport | null>(null)
  const [isReportLoading, setIsReportLoading] = useState(false)

  // tRPC queries
  const { data: myGroupsData, refetch: refetchGroups, isLoading: groupsLoading } =
    trpc.community.myGroups.useQuery(undefined, { enabled: isAuthenticated })
  const { data: myCommunities } = trpc.community.myCommunities.useQuery(undefined, { enabled: isAuthenticated })
  const isPlatformGroupManager = isSuperAdmin || user?.role === 'elevated_admin'
  const { data: managedCommunities } = trpc.community.listForRoleManagement.useQuery(undefined, {
    enabled: isAuthenticated && isPlatformGroupManager,
  })
  const communityOptions = isPlatformGroupManager
    ? (managedCommunities ?? [])
    : (myCommunities ?? []).filter((community) => ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(community.role))
  const canCreateGroup = isAuthenticated && (
    isPlatformGroupManager ||
    user?.role === 'admin' ||
    (myCommunities ?? []).some((community) => ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(community.role))
  )
  const createGroupMutation = trpc.community.createGroup.useMutation({
    onSuccess: async (result) => {
      toast.success(result.inviteCode
        ? `Group created. Join code: ${result.inviteCode}`
        : 'Group created successfully.')
      setNewGroupName('')
      setNewGroupDescription('')
      setShowCreateGroup(false)
      setSearchParams(result.group?.id ? { group: String(result.group.id) } : {})
      setSelectedGroupId(result.group?.id ?? null)
      await refetchGroups()
    },
    onError: (error) => toast.error(error.message),
  })
  const myGroups = myGroupsData as Array<{
    id: number
    name: string
    category: string
    role: string
    inviteCode?: string | null
  }> | undefined

  // Previously joined groups are restored from the database and can be opened by URL.
  const requestedGroupId = Number(searchParams.get('group'))
  const requestedGroupIsJoined = Number.isSafeInteger(requestedGroupId) && myGroups?.some((group) => group.id === requestedGroupId)
  const activeGroupId = selectedGroupId ?? (requestedGroupIsJoined ? requestedGroupId : myGroups?.[0]?.id ?? null)

  const { data: groupDetailsData, refetch: refetchDetails } =
    trpc.community.groupDetails.useQuery(
      { groupId: activeGroupId! },
      { enabled: !!activeGroupId }
    )
  const groupDetails = groupDetailsData as {
    group: { id: number; communityId: number; name: string; description: string | null; category: string; inviteCode?: string | null }
    myRole: string | null
    announcements: Array<{
      id: number
      title: string
      body: string
      priority: string
      createdAt: Date | string
      authorName: string | null
    }>
    assignments: Array<{
      id: number
      bookNumber: number
      chapter: number
      title: string
      description: string | null
      dueDate: Date | string
    }>
  } | undefined

  const { data: teacherOverview } = trpc.community.teacherOverview.useQuery(
    { groupId: activeGroupId! },
    {
      enabled:
        !!activeGroupId &&
        (groupDetails?.myRole === 'teacher' || groupDetails?.myRole === 'assistant_teacher'),
    }
  )

  const isTeacher =
    groupDetails?.myRole === 'teacher' || groupDetails?.myRole === 'assistant_teacher'

  // Fetch Teacher Roster
  const fetchRoster = useCallback(async () => {
    if (!activeGroupId || !isTeacher) return
    setIsRosterLoading(true)
    try {
      const res = await fetch(`/api/dashboard/roster?groupId=${activeGroupId}`, {
        headers: await getAuthHeader(),
      })
      const data = await res.json() as RosterResponse
      if (!res.ok) throw new Error(data.error || 'Could not load the student roster')
      const students = Array.isArray(data.students) ? data.students : []
      setRoster(students)
      setAttendanceRecordsState(
        Object.fromEntries(students.map((student) => [student.userId, 'present' as const])),
      )
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, 'Could not load the student roster'))
    } finally {
      setIsRosterLoading(false)
    }
  }, [activeGroupId, isTeacher])

  // Fetch Weekly Report
  const fetchWeeklyReport = useCallback(async () => {
    if (!activeGroupId || !isTeacher) return
    setIsReportLoading(true)
    try {
      const res = await fetch(`/api/dashboard/reports/weekly?groupId=${activeGroupId}`, {
        headers: await getAuthHeader(),
      })
      const data = await res.json() as WeeklyReport
      if (!res.ok) throw new Error(data.error || 'Could not load the weekly report')
      setWeeklyReport(data)
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, 'Could not load the weekly report'))
    } finally {
      setIsReportLoading(false)
    }
  }, [activeGroupId, isTeacher])

  useEffect(() => {
    if (activeGroupId && isTeacher) {
      if (teacherTab === 'roster' || teacherTab === 'attendance') {
        // The fetch callback updates request state after the async request settles.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void fetchRoster()
      } else if (teacherTab === 'report') {
        void fetchWeeklyReport()
      }
    }
  }, [activeGroupId, teacherTab, isTeacher, fetchRoster, fetchWeeklyReport])

  const refreshTeacherData = useCallback(async () => {
    if (!activeGroupId || !isTeacher) return
    if (teacherTab === 'roster' || teacherTab === 'attendance') {
      await fetchRoster()
    } else if (teacherTab === 'report') {
      await fetchWeeklyReport()
    }
  }, [activeGroupId, isTeacher, teacherTab, fetchRoster, fetchWeeklyReport])

  useDatabaseRealtimeRefresh(refreshTeacherData)

  // Join group using 6-digit code
  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inviteCode.trim()) return

    setIsJoining(true)
    try {
      if (userWhatsApp.trim()) {
        try {
          localStorage.setItem('user_whatsapp_number', userWhatsApp.trim())
        } catch { /* Browser storage may be unavailable in privacy mode. */ }
      }

      const res = await fetch('/api/groups/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify({
          inviteCode: inviteCode.trim(),
          whatsappNumber: userWhatsApp.trim() || undefined,
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || 'Failed to join group')
      }

      toast.success(data.message || `Joined ${data.groupName}!`)
      setInviteCode('')
      refetchGroups()
      setSelectedGroupId(data.groupId)
      setSearchParams({ group: String(data.groupId) })
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, 'Could not join class. Check the invite code.'))
    } finally {
      setIsJoining(false)
    }
  }

  const handleCreateGroup = (event: React.FormEvent) => {
    event.preventDefault()
    if (!newGroupName.trim()) return
    if (!newGroupCommunityId && communityOptions.length > 0) {
      toast.error('Choose the community where this group should be created.')
      return
    }
    createGroupMutation.mutate({
      communityId: newGroupCommunityId || communityOptions[0]?.id || undefined,
      name: newGroupName.trim(),
      description: newGroupDescription.trim() || undefined,
      category: newGroupCategory.trim() || 'General Fellowship',
      privacySetting: newGroupPrivacy,
      onlyAdminsCanPost: newGroupAdminsOnly,
    })
  }

  // Publish announcement
  const handlePostAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeGroupId || !announcementTitle.trim() || !announcementBody.trim()) return

    setIsPosting(true)
    try {
      const res = await fetch('/api/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify({
          groupId: activeGroupId,
          title: announcementTitle.trim(),
          body: announcementBody.trim(),
          priority,
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || 'Failed to post announcement')
      }

      toast.success('Announcement published & push notification dispatched!')
      setAnnouncementTitle('')
      setAnnouncementBody('')
      refetchDetails()
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, 'Error posting announcement.'))
    } finally {
      setIsPosting(false)
    }
  }

  // Generate / refresh invite code
  const handleGenerateCode = async () => {
    if (!activeGroupId) return
    try {
      const res = await fetch('/api/groups/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify({ groupId: activeGroupId, regenerate: true }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      toast.success(`New invite code generated: ${data.inviteCode}`)
      refetchGroups()
      refetchDetails()
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, 'Could not generate code'))
    }
  }

  // Send gentle reminder to student
  const handleSendReminder = async (studentId: string, studentName: string) => {
    if (!activeGroupId) return
    try {
      const res = await fetch('/api/teacher/followup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify({
          groupId: activeGroupId,
          studentId,
          actionType: 'reminder_sent',
        }),
      })
      if (!res.ok) throw new Error('Failed to send reminder')
      toast.success(`Gentle reading reminder sent to ${studentName}`)
    } catch {
      toast.error('Could not send reminder')
    }
  }

  // Save attendance session and records
  const handleSaveAttendance = async () => {
    if (!activeGroupId || roster.length === 0) return
    setIsSavingAttendance(true)

    try {
      // 1. Create session
      const sessionRes = await fetch('/api/attendance/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify({
          groupId: activeGroupId,
          title: `Sunday School - ${format(new Date(), 'MMM d, yyyy')}`,
          sessionType: 'sunday_school',
        }),
      })
      const sessionData = await sessionRes.json()
      if (!sessionRes.ok) throw new Error(sessionData.error || 'Failed to create session')

      // 2. Record students and guest attendees
      const records = [
        ...Object.entries(attendanceRecordsState).map(([userId, status]) => ({
          userId,
          status,
          isGuest: false,
        })),
        ...guestList.map((g) => ({
          guestName: g.name,
          guestPhone: g.phone || null,
          status: g.status,
          isGuest: true,
        })),
      ]

      const recordRes = await fetch('/api/attendance/record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify({
          sessionId: sessionData.session.id,
          records,
        }),
      })

      if (!recordRes.ok) throw new Error('Failed to save attendance marks')

      toast.success(`Attendance saved for ${records.length} attendees (${roster.length} students, ${guestList.length} visitors)!`)
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, 'Error recording attendance'))
    } finally {
      setIsSavingAttendance(false)
    }
  }

  // Download CSV report
  const handleDownloadCsv = () => {
    if (!weeklyReport?.csvExport) return
    const blob = new Blob([weeklyReport.csvExport], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', `${groupDetails?.group.name || 'class'}_weekly_report.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    toast.success('CSV report downloaded!')
  }

  if (authLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center text-sm text-zinc-500">
        Loading community access…
      </div>
    )
  }

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-4xl space-y-6">
        <section className="rounded-3xl border border-amber-100 bg-gradient-to-br from-amber-50 via-white to-orange-50 p-6 shadow-sm dark:border-amber-950/60 dark:from-zinc-900 dark:via-zinc-950 dark:to-amber-950/20 sm:p-10">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500 text-zinc-950">
            <Users className="h-6 w-6" />
          </div>
          <p className="mt-5 text-xs font-bold uppercase tracking-[0.18em] text-amber-700 dark:text-amber-400">Community & Fellowship</p>
          <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-zinc-950 dark:text-white sm:text-4xl">Grow together in faith.</h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-zinc-600 dark:text-zinc-300">
            Discover how Daily Love For Jesus supports Sunday School classes, small groups, Bible-reading accountability, fellowship announcements and teacher-led encouragement.
          </p>
          <div className="mt-7 grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-amber-100 bg-white/80 p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
              <BookOpen className="h-5 w-5 text-amber-600" />
              <h2 className="mt-3 text-sm font-bold text-zinc-900 dark:text-white">Study Scripture</h2>
              <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">Follow shared reading plans and build consistent Bible-reading habits.</p>
            </div>
            <div className="rounded-2xl border border-amber-100 bg-white/80 p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
              <Users className="h-5 w-5 text-amber-600" />
              <h2 className="mt-3 text-sm font-bold text-zinc-900 dark:text-white">Join a group</h2>
              <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">Connect to your Sunday School class or fellowship using an invitation code.</p>
            </div>
            <div className="rounded-2xl border border-amber-100 bg-white/80 p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
              <Megaphone className="h-5 w-5 text-amber-600" />
              <h2 className="mt-3 text-sm font-bold text-zinc-900 dark:text-white">Stay connected</h2>
              <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">Receive group announcements and encouragement from your leaders.</p>
            </div>
          </div>
          <div className="mt-8 flex flex-wrap gap-3">
            <button type="button" onClick={() => navigate('/login')} className="rounded-xl bg-amber-500 px-5 py-3 text-sm font-bold text-zinc-950 hover:bg-amber-600">Sign in or create an account</button>
            <button type="button" onClick={() => navigate('/')} className="rounded-xl border border-zinc-300 px-5 py-3 text-sm font-semibold text-zinc-700 hover:bg-white dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900">Continue exploring publicly</button>
          </div>
          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">You can read the Bible, devotionals and hymns without registering. An account is only needed for personal and group participation.</p>
        </section>
      </div>
    )
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Page Title */}
      <div className="pb-2 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-zinc-950 dark:text-zinc-50 flex items-center gap-2.5">
            <Users className="w-7 h-7 text-amber-500" />
            Community & Sunday School
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-0.5">
            Bible reading tracking, teacher roster, attendance & fellowship announcements
          </p>
        </div>
      </div>

      {/* Group creation is available to platform admins and Community Owners/Admins. */}
      {canCreateGroup && (
        <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Group management</h2>
              <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">Create a real group in an approved community. Your role and community membership are checked by the server.</p>
            </div>
            <button
              type="button"
              onClick={() => {
                const next = !showCreateGroup
                setShowCreateGroup(next)
                if (!next && searchParams.get('createGroup') === '1') setSearchParams({})
              }}
              className="min-h-10 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-amber-500 dark:text-zinc-950"
            >
              {showCreateGroup ? 'Close' : 'Create group'}
            </button>
          </div>
          {showCreateGroup && (
            <form onSubmit={handleCreateGroup} className="space-y-3 border-t border-zinc-100 pt-3 dark:border-zinc-800">
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="min-w-0 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  Group name
                  <input
                    value={newGroupName}
                    onChange={(event) => setNewGroupName(event.target.value)}
                    required
                    minLength={3}
                    maxLength={100}
                    placeholder="e.g. Bible Study Circle"
                    className="mt-1 min-h-11 w-full min-w-0 rounded-xl border border-zinc-200 bg-white px-3 text-sm font-normal text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </label>
                <label className="min-w-0 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  Community
                  <select
                    value={newGroupCommunityId || communityOptions[0]?.id || ''}
                    onChange={(event) => setNewGroupCommunityId(event.target.value)}
                    disabled={communityOptions.length <= 1}
                    className="mt-1 min-h-11 w-full min-w-0 rounded-xl border border-zinc-200 bg-white px-3 text-sm font-normal text-zinc-900 disabled:opacity-70 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  >
                    <option value="">Choose a community...</option>
                    {communityOptions.map((community) => (
                      <option key={community.id} value={community.id}>{community.name}</option>
                    ))}
                  </select>
                </label>
                <label className="min-w-0 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  Category
                  <input
                    value={newGroupCategory}
                    onChange={(event) => setNewGroupCategory(event.target.value)}
                    maxLength={100}
                    className="mt-1 min-h-11 w-full min-w-0 rounded-xl border border-zinc-200 bg-white px-3 text-sm font-normal text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </label>
                <label className="min-w-0 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  Visibility
                  <select
                    value={newGroupPrivacy}
                    onChange={(event) => setNewGroupPrivacy(event.target.value as 'public' | 'private' | 'hidden')}
                    className="mt-1 min-h-11 w-full min-w-0 rounded-xl border border-zinc-200 bg-white px-3 text-sm font-normal text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  >
                    <option value="public">Public</option>
                    <option value="private">Private (code required)</option>
                    {isPlatformGroupManager && <option value="hidden">Hidden (platform admins only)</option>}
                  </select>
                </label>
              </div>
              <label className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                Description
                <textarea
                  value={newGroupDescription}
                  onChange={(event) => setNewGroupDescription(event.target.value)}
                  rows={2}
                  maxLength={2000}
                  placeholder="What is this group for?"
                  className="mt-1 w-full min-w-0 resize-y rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-normal text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </label>
              <label className="flex items-start gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={newGroupAdminsOnly}
                  onChange={(event) => setNewGroupAdminsOnly(event.target.checked)}
                  className="mt-0.5"
                />
                Only group admins and teachers can post announcements.
              </label>
              {communityOptions.length === 0 && (
                <p className="text-xs text-amber-700 dark:text-amber-300">No eligible community is available. A Community Owner or Community Admin must be assigned first.</p>
              )}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[11px] leading-5 text-zinc-500">A unique invitation code is generated automatically. You are added as the group teacher.</p>
                <button
                  type="submit"
                  disabled={createGroupMutation.isPending || communityOptions.length === 0 || !newGroupName.trim()}
                  className="min-h-11 rounded-xl bg-amber-500 px-5 py-2 text-xs font-bold text-zinc-950 disabled:opacity-50"
                >
                  {createGroupMutation.isPending ? 'Creating...' : 'Create group'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Join Group with 6-Digit Code */}
      <section className="bg-gradient-to-r from-amber-500 to-orange-500 rounded-2xl p-4 text-white shadow-md">
        <div className="flex items-center gap-2 mb-2">
          <KeyRound className="w-4 h-4 text-amber-100" />
          <h2 className="text-sm font-bold uppercase tracking-wider text-amber-100">
            Join Class or Small Group
          </h2>
        </div>
        <p className="text-xs text-white/90 mb-3">
          Enter the 6-digit invite code provided by your Sunday School teacher or fellowship leader.
        </p>
        <form onSubmit={handleJoin} className="space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              placeholder="Class Code (e.g. LF8421)"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
              maxLength={10}
              className="flex-1 px-3 py-2 rounded-xl bg-white text-gray-900 font-mono font-bold tracking-wider placeholder:font-sans placeholder:font-normal placeholder:text-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-amber-300"
            />
            <input
              type="tel"
              placeholder="Your WhatsApp Number (e.g. +234 801 234 5678)"
              value={userWhatsApp}
              onChange={(e) => setUserWhatsApp(e.target.value)}
              className="flex-1 px-3 py-2 rounded-xl bg-white text-gray-900 placeholder:text-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-amber-300"
            />
            <button
              type="submit"
              disabled={isJoining || !inviteCode.trim()}
              className="px-5 py-2 bg-slate-900 text-white font-bold text-xs rounded-xl hover:bg-slate-800 disabled:opacity-50 transition-all flex items-center justify-center gap-1.5"
            >
              {isJoining ? 'Joining...' : 'Join Class'}
            </button>
          </div>
          <p className="text-[10px] text-white/80">
            * WhatsApp number is automatically linked to your class teacher roster for attendance and fellowship updates.
          </p>
        </form>
      </section>

      {/* Group Selector Pills */}
      {myGroups && myGroups.length > 0 && (
        <div className="space-y-2">
          <label className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
            My Enrolled Classes
          </label>
          <div className="flex flex-wrap gap-2 pb-1">
            {myGroups.map((g) => {
              const isActive = g.id === activeGroupId
              return (
                <Link
                  key={g.id}
                  to={`/community?group=${g.id}`}
                  onClick={() => {
                    setSelectedGroupId(g.id)
                    setTeacherTab('overview')
                  }}
                  className={`max-w-full break-words px-3 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 ${
                    isActive
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'bg-white text-gray-700 border border-gray-200 hover:border-amber-400'
                  }`}
                >
                  {g.role === 'teacher' ? (
                    <GraduationCap className="w-3.5 h-3.5 text-amber-200" />
                  ) : (
                    <Users className="w-3.5 h-3.5 opacity-60" />
                  )}
                  {g.name}
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full uppercase ${
                      isActive ? 'bg-amber-700/60 text-white' : 'bg-gray-100 text-gray-500'
                    }`}
                  >
                    {g.role}
                  </span>
                </Link>
              )
            })}
          </div>
        </div>
      )}

      {/* Active Group Content View */}
      {activeGroupId && groupDetails?.group ? (
        <div className="space-y-6">
          {/* Group Header Card */}
          <div className="bg-white rounded-2xl p-4 border border-gray-200/80 shadow-sm space-y-3">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 bg-amber-50 px-2 py-0.5 rounded-md">
                  {groupDetails.group.category}
                </span>
                <h2 className="text-xl font-bold text-gray-900 mt-1">
                  {groupDetails.group.name}
                </h2>
                <p className="text-xs text-gray-500">{groupDetails.group.description}</p>
              </div>

              {/* Class Invite Code Badge */}
              <div className="text-right">
                <span className="text-[10px] font-medium text-gray-400">Class Code</span>
                <p className="text-sm font-mono font-bold text-amber-700 bg-amber-100/60 px-2.5 py-1 rounded-lg">
                  {groupDetails.group.inviteCode || 'N/A'}
                </p>
                {isTeacher && (
                  <button
                    onClick={handleGenerateCode}
                    className="text-[10px] text-amber-600 hover:underline mt-0.5 block"
                  >
                    New Code
                  </button>
                )}
              </div>
            </div>

            {/* Workstation & Fellowship Tabs */}
            <div className="flex flex-wrap gap-1.5 border-t border-gray-100 pt-2">
              <button
                onClick={() => setTeacherTab('overview')}
                className={`max-w-full whitespace-normal px-3 py-1.5 text-left text-xs font-semibold leading-4 transition-all ${
                  teacherTab === 'overview'
                    ? 'bg-amber-100 text-amber-900'
                    : 'text-gray-500 hover:bg-gray-50'
                }`}
              >
                Overview & Reading
              </button>

              <button
                onClick={() => setTeacherTab('chat')}
                className={`max-w-full whitespace-normal px-3 py-1.5 text-left text-xs font-semibold leading-4 transition-all flex items-center gap-1.5 ${
                  teacherTab === 'chat'
                    ? 'bg-amber-100 text-amber-900'
                    : 'text-gray-500 hover:bg-gray-50'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Chat & Announcements</span>
              </button>

              {isTeacher && (
                <>
                  <button
                    onClick={() => setTeacherTab('roster')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      teacherTab === 'roster'
                        ? 'bg-amber-100 text-amber-900'
                        : 'text-gray-500 hover:bg-gray-50'
                    }`}
                  >
                    Student Streaks ({roster.length || teacherOverview?.totalStudents || 0})
                  </button>
                  <button
                    onClick={() => setTeacherTab('attendance')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      teacherTab === 'attendance'
                        ? 'bg-amber-100 text-amber-900'
                        : 'text-gray-500 hover:bg-gray-50'
                    }`}
                  >
                    Take Attendance
                  </button>
                  <button
                    onClick={() => setTeacherTab('report')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      teacherTab === 'report'
                        ? 'bg-amber-100 text-amber-900'
                        : 'text-gray-500 hover:bg-gray-50'
                    }`}
                  >
                    Weekly Report
                  </button>
                </>
              )}
            </div>
          </div>

          {/* TAB 1: OVERVIEW & READING ASSIGNMENTS */}
          {teacherTab === 'overview' && (
            <>
              {/* Active Reading Assignments */}
              <section className="space-y-3">
                <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4 text-amber-600" />
                  Weekly Reading Assignments
                </h3>

                {groupDetails.assignments && groupDetails.assignments.length > 0 ? (
                  <div className="space-y-2">
                    {groupDetails.assignments.map((assignment) => (
                      <div
                        key={assignment.id}
                        onClick={() =>
                          navigate(`/bible/${assignment.bookNumber}/${assignment.chapter}`)
                        }
                        className="bg-white rounded-xl p-3.5 border border-gray-200/80 hover:border-amber-400 transition-all cursor-pointer shadow-sm flex items-center justify-between"
                      >
                        <div>
                          <h4 className="text-sm font-bold text-gray-800">{assignment.title}</h4>
                          <p className="text-xs text-gray-500 mt-0.5 line-clamp-1">
                            {assignment.description}
                          </p>
                          <div className="flex items-center gap-2 mt-2 text-[10px] text-gray-400">
                            <Calendar className="w-3 h-3" />
                            <span>Due: {format(new Date(assignment.dueDate), 'MMM d, yyyy')}</span>
                          </div>
                        </div>

                        <button className="px-3 py-1.5 bg-amber-500 text-white rounded-lg text-xs font-semibold hover:bg-amber-600">
                          Read Passage
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="bg-gray-50 rounded-xl p-4 text-center border border-dashed border-gray-200">
                    <p className="text-xs text-gray-400">No active reading assignments for this class.</p>
                  </div>
                )}
              </section>

              {/* Teacher: Announcement Composer */}
              {isTeacher && (
                <section className="bg-white rounded-2xl p-4 border border-gray-200/80 shadow-sm space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                      <Megaphone className="w-4 h-4 text-amber-600" />
                      Post Class Announcement
                    </h3>
                    <span className="text-[10px] bg-amber-100 text-amber-800 font-semibold px-2 py-0.5 rounded">
                      Dispatches Push
                    </span>
                  </div>

                  <form onSubmit={handlePostAnnouncement} className="space-y-2">
                    <input
                      type="text"
                      placeholder="Announcement title"
                      value={announcementTitle}
                      onChange={(e) => setAnnouncementTitle(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <textarea
                      placeholder="Type your message to all class members..."
                      value={announcementBody}
                      onChange={(e) => setAnnouncementBody(e.target.value)}
                      rows={3}
                      className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <div className="flex items-center justify-between pt-1">
                      <select
                        value={priority}
                        onChange={(e) => setPriority(e.target.value as 'normal' | 'high' | 'urgent')}
                        className="px-2 py-1 text-xs border border-gray-200 rounded-lg text-gray-700 bg-white"
                      >
                        <option value="normal">Priority: Normal</option>
                        <option value="high">Priority: High</option>
                        <option value="urgent">Priority: Urgent</option>
                      </select>

                      <button
                        type="submit"
                        disabled={isPosting || !announcementTitle.trim() || !announcementBody.trim()}
                        className="px-4 py-1.5 bg-amber-600 text-white font-semibold text-xs rounded-xl hover:bg-amber-700 disabled:opacity-50 transition-all flex items-center gap-1.5"
                      >
                        <Send className="w-3 h-3" />
                        {isPosting ? 'Sending...' : 'Broadcast'}
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {/* Announcements Feed */}
              <section className="space-y-3">
                <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                  <Megaphone className="w-4 h-4 text-amber-600" />
                  Class Announcements Feed
                </h3>

                {groupDetails.announcements && groupDetails.announcements.length > 0 ? (
                  <div className="space-y-2.5">
                    {groupDetails.announcements.map((ann) => (
                      <div
                        key={ann.id}
                        className="bg-white rounded-xl p-4 border border-gray-200/80 shadow-sm space-y-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <h4 className="text-sm font-bold text-gray-900">{ann.title}</h4>
                          {ann.priority === 'urgent' && (
                            <span className="text-[9px] bg-red-100 text-red-700 font-bold px-1.5 py-0.5 rounded">
                              Urgent
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-gray-600 leading-relaxed">{ann.body}</p>
                        <div className="flex items-center justify-between pt-2 border-t border-gray-50 text-[10px] text-gray-400">
                          <span>Posted by {ann.authorName || 'Teacher'}</span>
                          <span>{format(new Date(ann.createdAt), 'MMM d, h:mm a')}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="bg-gray-50 rounded-xl p-4 text-center border border-dashed border-gray-200">
                    <p className="text-xs text-gray-400">No announcements posted yet.</p>
                  </div>
                )}
              </section>
            </>
          )}

          {/* TAB: CHAT & ANNOUNCEMENTS */}
          {teacherTab === 'chat' && (
            <section className="space-y-4">
              <CommunityChat
                key={`community-chat-${groupDetails.group.communityId}-${activeGroupId}`}
                communityId={String(groupDetails.group.communityId)}
                groupId={activeGroupId}
                groupName={groupDetails.group.name}
                isGroupAdmin={isTeacher}
                currentUserRole={isSuperAdmin ? 'superadmin' : user?.role === 'elevated_admin' ? 'elevated_admin' : isTeacher ? 'admin' : 'user'}
              />
            </section>
          )}

          {/* TAB 2: STUDENT ROSTER & STREAKS */}
          {teacherTab === 'roster' && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-amber-500" />
                  Student Reading Streaks & Activity
                </h3>
                <span className="text-xs text-gray-500 font-medium">
                  {roster.length} enrolled students
                </span>
              </div>

              {isRosterLoading ? (
                <div className="py-12 text-center text-xs text-gray-400">Loading student roster...</div>
              ) : roster.length > 0 ? (
                <div className="space-y-2">
                  {roster.map((student) => (
                    <div
                      key={student.userId}
                      className="bg-white rounded-xl p-3 border border-gray-200 shadow-xs flex items-center justify-between"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-full bg-amber-100 text-amber-800 font-bold text-xs flex items-center justify-center">
                          {student.name ? student.name.charAt(0).toUpperCase() : 'M'}
                        </div>
                        <div>
                          <h4 className="text-xs font-bold text-gray-900">{student.name}</h4>
                          <div className="flex items-center gap-2 mt-0.5 text-[10px] text-gray-500">
                            <span className="flex items-center text-amber-600 font-bold">
                              <Flame className="w-3 h-3 mr-0.5 fill-amber-500" />
                              {student.currentStreakDays}d streak
                            </span>
                            <span>•</span>
                            <span>{student.totalChaptersRead} ch. read</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleSendReminder(student.userId, student.name)}
                          className="px-2.5 py-1 text-[11px] font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 rounded-lg transition-colors flex items-center gap-1"
                          title="Send gentle push reminder"
                        >
                          <Bell className="w-3 h-3" />
                          Remind
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="bg-gray-50 rounded-xl p-6 text-center text-xs text-gray-400">
                  No students have joined this class yet. Share code <span className="font-mono font-bold text-amber-600">{groupDetails.group.inviteCode}</span>!
                </div>
              )}
            </section>
          )}

          {/* TAB 3: TAKE ATTENDANCE */}
          {teacherTab === 'attendance' && (
            <section className="bg-white rounded-2xl p-4 border border-gray-200 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    Today's Class Attendance
                  </h3>
                  <p className="text-[11px] text-gray-500">{format(new Date(), 'EEEE, MMMM d, yyyy')}</p>
                </div>
                <button
                  onClick={handleSaveAttendance}
                  disabled={isSavingAttendance || roster.length === 0}
                  className="px-3.5 py-1.5 bg-emerald-600 text-white font-semibold text-xs rounded-xl hover:bg-emerald-700 disabled:opacity-50 transition-all flex items-center gap-1"
                >
                  <Check className="w-3.5 h-3.5" />
                  {isSavingAttendance ? 'Saving...' : 'Save Attendance'}
                </button>
              </div>

              {roster.length > 0 ? (
                <div className="divide-y divide-gray-100">
                  {roster.map((student) => {
                    const status = attendanceRecordsState[student.userId] || 'present'
                    return (
                      <div key={student.userId} className="py-2.5 flex items-center justify-between">
                        <span className="text-xs font-medium text-gray-800">{student.name}</span>
                        <div className="flex gap-1">
                          {(['present', 'absent', 'late', 'excused'] as const).map((s) => (
                            <button
                              key={s}
                              onClick={() =>
                                setAttendanceRecordsState((prev) => ({
                                  ...prev,
                                  [student.userId]: s,
                                }))
                              }
                              className={`px-2 py-0.5 text-[10px] font-bold rounded capitalize transition-all ${
                                status === s
                                  ? s === 'present'
                                    ? 'bg-emerald-500 text-white'
                                    : s === 'absent'
                                    ? 'bg-rose-500 text-white'
                                    : s === 'late'
                                    ? 'bg-amber-500 text-white'
                                    : 'bg-blue-500 text-white'
                                  : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                              }`}
                            >
                              {s}
                            </button>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="text-xs text-gray-400 text-center py-4">No enrolled students to mark.</p>
              )}
              {/* Guest / Visitor Attendance */}
              <div className="pt-4 border-t border-gray-100 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-gray-800">
                      Sunday School Visitors & Guests (Non-Users)
                    </h4>
                    <p className="text-[10px] text-gray-500">
                      Record attendance for guests who do not have an app account
                    </p>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row items-center gap-2">
                  <input
                    type="text"
                    placeholder="Visitor full name (e.g. Sister Grace Oladele)"
                    value={newGuestName}
                    onChange={(e) => setNewGuestName(e.target.value)}
                    className="flex-1 bg-gray-50 border border-gray-200 rounded-xl px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-amber-500 w-full"
                  />
                  <input
                    type="tel"
                    placeholder="Visitor WhatsApp Number (e.g. +234 801 234 5678)"
                    value={newGuestPhone}
                    onChange={(e) => setNewGuestPhone(e.target.value)}
                    className="flex-1 bg-gray-50 border border-gray-200 rounded-xl px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-amber-500 w-full"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newGuestName.trim()) return
                      setGuestList((prev) => [
                        ...prev,
                        {
                          id: `guest_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
                          name: newGuestName.trim(),
                          phone: newGuestPhone.trim(),
                          status: 'present',
                        },
                      ])
                      setNewGuestName('')
                      setNewGuestPhone('')
                      toast.success('Visitor contact added to attendance!')
                    }}
                    className="px-4 py-1.5 bg-amber-500 text-white font-bold text-xs rounded-xl hover:bg-amber-600 whitespace-nowrap w-full sm:w-auto"
                  >
                    + Add Visitor
                  </button>
                </div>

                {guestList.length > 0 && (
                  <div className="divide-y divide-gray-100 border border-amber-100 rounded-xl p-2 bg-amber-50/30">
                    {guestList.map((guest) => (
                      <div key={guest.id} className="py-2 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-gray-900">{guest.name}</span>
                          {guest.phone && (
                            <span className="text-[10px] text-gray-500 font-mono">📱 {guest.phone}</span>
                          )}
                          <span className="px-1.5 py-0.5 bg-amber-100 text-amber-800 text-[9px] font-bold rounded">Guest</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="flex gap-1">
                            {(['present', 'late', 'absent', 'excused'] as const).map((s) => (
                              <button
                                key={s}
                                type="button"
                                onClick={() =>
                                  setGuestList((prev) =>
                                    prev.map((g) => (g.id === guest.id ? { ...g, status: s } : g))
                                  )
                                }
                                className={`px-2 py-0.5 text-[10px] font-bold rounded capitalize transition-all ${
                                  guest.status === s
                                    ? s === 'present'
                                      ? 'bg-emerald-500 text-white'
                                      : s === 'absent'
                                      ? 'bg-rose-500 text-white'
                                      : s === 'late'
                                      ? 'bg-amber-500 text-white'
                                      : 'bg-blue-500 text-white'
                                    : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                                }`}
                              >
                                {s}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => setGuestList((prev) => prev.filter((g) => g.id !== guest.id))}
                            className="text-gray-400 hover:text-rose-500 text-xs px-1"
                            title="Remove visitor"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* TAB 4: WEEKLY REPORT & CSV EXPORT */}
          {teacherTab === 'report' && (
            <section className="bg-white rounded-2xl p-4 border border-gray-200 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                    <FileSpreadsheet className="w-4 h-4 text-amber-600" />
                    Weekly Participation Report
                  </h3>
                  <p className="text-[11px] text-gray-500">Last 7 Days Activity Analysis</p>
                </div>
                <button
                  onClick={handleDownloadCsv}
                  disabled={!weeklyReport?.csvExport}
                  className="px-3.5 py-1.5 bg-slate-900 text-white font-semibold text-xs rounded-xl hover:bg-slate-800 disabled:opacity-50 transition-all flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </button>
              </div>

              {isReportLoading ? (
                <div className="py-12 text-center text-xs text-gray-400">Calculating report...</div>
              ) : weeklyReport ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="bg-amber-50 rounded-xl p-3 text-center">
                      <span className="text-[10px] font-semibold text-gray-500">Active Rate</span>
                      <p className="text-lg font-bold text-amber-700">
                        {weeklyReport?.metrics?.readingCompletionRate ?? 0}%
                      </p>
                    </div>
                    <div className="bg-emerald-50 rounded-xl p-3 text-center">
                      <span className="text-[10px] font-semibold text-emerald-600">Chapters Read</span>
                      <p className="text-lg font-bold text-emerald-700">
                        {weeklyReport?.metrics?.totalChaptersCompleted ?? 0}
                      </p>
                    </div>
                    <div className="bg-blue-50 rounded-xl p-3 text-center">
                      <span className="text-[10px] font-semibold text-blue-600">Trend (vs Prev Wk)</span>
                      <p className="text-lg font-bold text-blue-700">
                        {(weeklyReport?.metrics?.chaptersTrendPercent ?? 0) >= 0 ? '+' : ''}
                        {weeklyReport?.metrics?.chaptersTrendPercent ?? 0}%
                      </p>
                    </div>
                  </div>

                  <div className="border border-gray-100 rounded-xl overflow-hidden text-xs">
                    <div className="bg-gray-50 px-3 py-2 font-bold text-gray-700 flex justify-between">
                      <span>Student</span>
                      <span>Chapters Read (7d)</span>
                    </div>
                    <div className="divide-y divide-gray-100">
                      {weeklyReport.students?.map((s) => (
                        <div key={s.userId} className="px-3 py-2 flex items-center justify-between">
                          <span className="text-gray-800 font-medium">{s.name}</span>
                          <span className={`font-bold ${s.chaptersReadThisWeek > 0 ? 'text-emerald-600' : 'text-gray-400'}`}>
                            {s.chaptersReadThisWeek} ch ({s.timeSpentMinutes} mins)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}
            </section>
          )}
        </div>
      ) : !groupsLoading && (!myGroups || myGroups.length === 0) ? (
        <div className="bg-white rounded-2xl p-6 text-center border border-gray-200 shadow-sm space-y-3">
          <Users className="w-10 h-10 text-amber-400 mx-auto" />
          <h3 className="text-base font-bold text-gray-800">You haven't joined a class yet</h3>
          <p className="text-xs text-gray-500 max-w-sm mx-auto">
            Ask your Sunday School teacher for their 6-digit class code to start tracking your reading and stay connected with your fellowship.
          </p>
        </div>
      ) : null}
    </div>
  )
}
