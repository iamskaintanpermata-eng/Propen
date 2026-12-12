import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Bike,
  BellRing,
  Camera,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Clock3,
  FileCheck2,
  FilePlus2,
  FileText,
  LayoutDashboard,
  Leaf,
  LogOut,
  Map,
  MapPin,
  Menu,
  MoreHorizontal,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  Users,
  UserRound,
  X,
} from 'lucide-react'
import type { ApiAssignment, ApiReport, ApiVehicle, Building, OfficialDisposal, User, UserRole } from './api'
import { apiRequest, apiUrl } from './api'
import MapPanel from './MapPanel'
import type { MapBuilding } from './MapPanel'
import 'leaflet/dist/leaflet.css'
import './App.css'

type Page = 'Ringkasan' | 'Laporan sampah' | 'Penugasan' | 'Armada' | 'Peta kampus' | 'Riwayat' | 'Pengguna' | 'Profil saya' | 'Pusat bantuan'
type ReportStatus = 'Menunggu Akumulasi' | 'Masuk Penugasan' | 'Dijemput' | 'Selesai'
type Condition = 'Normal' | 'Hampir penuh' | 'Penuh' | 'Mendesak'
type Report = {
  id: string
  buildingId: string
  building: string
  bags: number
  condition: Condition
  status: ReportStatus
  time: string
  reporter: string
  attachment: string | null
}

type DashboardStats = { totalReports: number; waiting: number; assigned: number; completed: number; activeTasks: number; verifiedDisposals: number }
type Disposal = {
  id_log_buang: string
  nama_lokasi_tpa: string
  koordinat_lat_tpa: number
  koordinat_long_tpa: number
  jumlah_kantong_dibuang: number
  url_foto_bukti_tpa: string
  status_verifikasi: string
  catatan_verifikasi: string | null
  waktu_buang: string
  penugasan: ApiAssignment
}
type Vehicle = ApiVehicle
type AttachmentPreview = { url: string; title: string }
type ManagedUser = User & {
  createdAt: string
  vehicles: { id_bentor: string; plat_nomor: string; status_operasional: string }[]
}
type ManagedUserInput = {
  username: string
  name: string
  phone: string
  role: UserRole
  status: 'aktif' | 'menunggu' | 'ditolak'
  password: string
}
type VehicleInput = {
  id_pemilik: string | null
  plat_nomor: string
  kapasitas_maks_kantong: number
  status_operasional: 'tersedia' | 'perbaikan'
}
type PendingConfirmation = {
  title: string
  description: string
  confirmLabel: string
  action: () => void | Promise<void>
  dangerous?: boolean
}

const todayLabel = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date())
const allPages: { label: Page; icon: LucideIcon; roles: UserRole[] }[] = [
  { label: 'Ringkasan', icon: LayoutDashboard, roles: ['admin', 'petugas_gedung', 'sopir_bentor'] },
  { label: 'Laporan sampah', icon: FileText, roles: ['admin', 'petugas_gedung'] },
  { label: 'Penugasan', icon: Truck, roles: ['admin', 'sopir_bentor'] },
  { label: 'Armada', icon: Bike, roles: ['admin'] },
  { label: 'Pengguna', icon: Users, roles: ['admin'] },
  { label: 'Peta kampus', icon: Map, roles: ['admin', 'petugas_gedung', 'sopir_bentor'] },
  { label: 'Riwayat', icon: Activity, roles: ['admin', 'petugas_gedung', 'sopir_bentor'] },
]

function displayReport(report: ApiReport): Report {
  return {
    id: report.id_laporan,
    buildingId: report.id_gedung,
    building: report.gedung.nama_gedung,
    bags: report.jumlah_kantong,
    condition: report.kondisi_sampah === 'Hampir Penuh' ? 'Hampir penuh' : report.kondisi_sampah as Condition,
    status: report.status_laporan === 'Menunggu Penugasan'
      ? 'Menunggu Akumulasi'
      : report.status_laporan === 'Ditugaskan'
        ? 'Masuk Penugasan'
        : report.status_laporan as ReportStatus,
    time: new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit' }).format(new Date(report.tanggal_lapor)),
    reporter: report.petugas.nama_lengkap,
    attachment: report.url_foto_sampah,
  }
}

function resolveAssignmentDisposal(
  assignment: ApiAssignment,
  locations: OfficialDisposal[],
  fallback: OfficialDisposal | null,
): OfficialDisposal | null {
  const configuredLocation = locations.find((location) => location.id === assignment.id_lokasi_tpa_target)
    || locations.find((location) => location.name === assignment.nama_lokasi_tpa_target
      && location.latitude === assignment.koordinat_lat_tpa_target
      && location.longitude === assignment.koordinat_long_tpa_target)
  if (assignment.koordinat_lat_tpa_target !== null && assignment.koordinat_long_tpa_target !== null) {
    return {
      id: assignment.id_lokasi_tpa_target || configuredLocation?.id || 'assignment-target',
      name: assignment.nama_lokasi_tpa_target,
      address: configuredLocation?.address || null,
      latitude: assignment.koordinat_lat_tpa_target,
      longitude: assignment.koordinat_long_tpa_target,
      radiusMeters: assignment.radius_geofence_tpa_target ?? configuredLocation?.radiusMeters ?? fallback?.radiusMeters ?? 100,
    }
  }
  return configuredLocation || fallback
}

function vapidKeyToBytes(key: string) {
  const padding = '='.repeat((4 - key.length % 4) % 4)
  const base64 = (key + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = window.atob(base64)
  return Uint8Array.from(raw, (character) => character.charCodeAt(0))
}

function App() {
  const [token, setToken] = useState(() => localStorage.getItem('sipes-token') || '')
  const [user, setUser] = useState<User | null>(null)
  const [sessionLoading, setSessionLoading] = useState(Boolean(token))
  const [activePage, setActivePage] = useState<Page>(() => new URLSearchParams(window.location.search).get('page') === 'Penugasan' ? 'Penugasan' : 'Ringkasan')
  const [reports, setReports] = useState<Report[]>([])
  const [buildings, setBuildings] = useState<Building[]>([])
  const [assignments, setAssignments] = useState<ApiAssignment[]>([])
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([])
  const [disposals, setDisposals] = useState<Disposal[]>([])
  const [officialDisposal, setOfficialDisposal] = useState<OfficialDisposal | null>(null)
  const [disposalLocations, setDisposalLocations] = useState<OfficialDisposal[]>([])
  const [stats, setStats] = useState<DashboardStats>({ totalReports: 0, waiting: 0, assigned: 0, completed: 0, activeTasks: 0, verifiedDisposals: 0 })
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('Semua status')
  const [modal, setModal] = useState<'report' | 'collection' | 'proof' | null>(null)
  const [attachmentPreview, setAttachmentPreview] = useState<AttachmentPreview | null>(null)
  const [proofAssignment, setProofAssignment] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [modalError, setModalError] = useState('')
  const [confirmation, setConfirmation] = useState<PendingConfirmation | null>(null)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [reportPhoto, setReportPhoto] = useState<File | null>(null)
  const [proofPhoto, setProofPhoto] = useState<File | null>(null)
  const [collectionPhoto, setCollectionPhoto] = useState<File | null>(null)
  const [collectionDetail, setCollectionDetail] = useState<{ assignmentId: string; detailId: string; building: string } | null>(null)
  const [driverPosition, setDriverPosition] = useState<{ latitude: number; longitude: number } | null>(null)
  const [focusedAssignmentId, setFocusedAssignmentId] = useState<string | null>(null)
  const [pushStatus, setPushStatus] = useState<'loading' | 'disabled' | 'permission-needed' | 'denied' | 'enabled' | 'error'>('loading')
  const [pushPublicKey, setPushPublicKey] = useState('')
  const [pushBusy, setPushBusy] = useState(false)
  const [pushError, setPushError] = useState('')
  const browserSupportsPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  const locationSentAt = useRef(0)

  useEffect(() => {
    if (!token) {
      return
    }
    let active = true
    apiRequest<{ user: User }>('/api/auth/me', token)
      .then(({ user: currentUser }) => {
        if (active) setUser(currentUser)
      })
      .catch((cause: Error) => {
        if (!active) return
        localStorage.removeItem('sipes-token')
        setToken('')
        setError(cause.message)
      })
      .finally(() => {
        if (active) setSessionLoading(false)
      })
    return () => { active = false }
  }, [token])

  useEffect(() => {
    if (!token || !user) return
    let active = true
    const optionalFleetRequest = user.role === 'admin'
      ? apiRequest<{ vehicles: Vehicle[] }>('/api/armada', token)
      : Promise.resolve({ vehicles: [] as Vehicle[] })
    const optionalUsersRequest = user.role === 'admin'
      ? apiRequest<{ users: ManagedUser[] }>('/api/admin/users', token)
      : Promise.resolve({ users: [] as ManagedUser[] })
    Promise.all([
      apiRequest<{ totalReports: number; waiting: number; assigned: number; completed: number; activeTasks: number; verifiedDisposals: number }>('/api/dashboard', token),
      apiRequest<{ reports: ApiReport[] }>('/api/laporan', token),
      apiRequest<{ buildings: Building[] }>('/api/gedung', token),
      apiRequest<{ assignments: ApiAssignment[] }>('/api/penugasan', token),
      apiRequest<{ disposals: Disposal[] }>('/api/riwayat', token),
      apiRequest<{ officialDisposal: OfficialDisposal | null; disposalLocations: OfficialDisposal[] }>('/api/config', token),
      optionalFleetRequest,
      optionalUsersRequest,
    ]).then(([dashboard, reportResult, buildingResult, assignmentResult, historyResult, configResult, fleetResult, userResult]) => {
      if (!active) return
      setStats(dashboard)
      setReports(reportResult.reports.map(displayReport))
      setBuildings(buildingResult.buildings)
      setAssignments(assignmentResult.assignments)
      setDisposals(historyResult.disposals)
      setOfficialDisposal(configResult.officialDisposal)
      setDisposalLocations(configResult.disposalLocations)
      setVehicles(fleetResult.vehicles)
      setManagedUsers(userResult.users)
    }).catch((cause: Error) => {
      if (active) setError(cause.message)
    })
    return () => { active = false }
  }, [token, user, refreshKey])

  useEffect(() => {
    if (user?.role !== 'sopir_bentor' || !token) return
    if (!browserSupportsPush) return
    let active = true
    async function checkPushSubscription() {
      try {
        const config = await apiRequest<{ enabled: boolean; publicKey: string | null }>('/api/push/config', token)
        if (!active) return
        if (!config.enabled || !config.publicKey) {
          setPushStatus('disabled')
          return
        }
        setPushPublicKey(config.publicKey)
        if (Notification.permission === 'denied') {
          setPushStatus('denied')
          return
        }
        if (Notification.permission !== 'granted') {
          setPushStatus('permission-needed')
          return
        }
        const registration = await navigator.serviceWorker.register('/sw.js')
        const subscription = await registration.pushManager.getSubscription()
        if (!active) return
        if (!subscription) {
          setPushStatus('permission-needed')
          return
        }
        await apiRequest('/api/push/subscriptions', token, {
          method: 'POST',
          body: JSON.stringify(subscription.toJSON()),
        })
        if (active) setPushStatus('enabled')
      } catch (cause) {
        if (!active) return
        setPushStatus('error')
        setPushError((cause as Error).message)
      }
    }
    void checkPushSubscription()
    return () => { active = false }
  }, [browserSupportsPush, token, user?.role])

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const handleServiceWorkerMessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type !== 'new-assignment') return
      setActivePage('Penugasan')
      setRefreshKey((current) => current + 1)
    }
    navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage)
    return () => navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage)
  }, [])

  const activeDriverAssignment = user?.role === 'sopir_bentor'
    ? assignments.find((assignment) => assignment.sopir?.id_pengguna === user.id
      && ['Dalam Perjalanan', 'Penjemputan', 'Menuju Pembuangan'].includes(assignment.status_tugas))
    : undefined
  const activeDriverAssignmentId = activeDriverAssignment?.id_penugasan

  useEffect(() => {
    if (!token || !activeDriverAssignmentId || !navigator.geolocation) return
    const assignmentId = activeDriverAssignmentId
    const watchId = navigator.geolocation.watchPosition((position) => {
      setDriverPosition({ latitude: position.coords.latitude, longitude: position.coords.longitude })
      const now = Date.now()
      if (now - locationSentAt.current < 30000) return
      locationSentAt.current = now
      apiRequest(`/api/penugasan/${encodeURIComponent(assignmentId)}/lokasi`, token, {
        method: 'PATCH',
        body: JSON.stringify({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
      }).catch((cause: Error) => setError(cause.message))
    }, (cause) => {
      setError(cause.code === cause.PERMISSION_DENIED
        ? 'Izinkan akses lokasi agar admin dapat memantau posisi bentor.'
        : 'Posisi GPS sopir tidak dapat diperbarui.')
    }, { enableHighAccuracy: true, maximumAge: 10000 });
    return () => navigator.geolocation.clearWatch(watchId)
  }, [token, activeDriverAssignmentId])

  useEffect(() => {
    if (activePage !== 'Penugasan') return
    const intervalId = window.setInterval(() => setRefreshKey((current) => current + 1), 15000)
    return () => window.clearInterval(intervalId)
  }, [activePage])

  const filteredReports = useMemo(() => reports.filter((report) => {
    const matchesSearch = `${report.id} ${report.building} ${report.reporter}`.toLowerCase().includes(search.toLowerCase())
    return matchesSearch && (statusFilter === 'Semua status' || report.status === statusFilter)
  }), [reports, search, statusFilter])

  function notify(message: string) {
    setNotice(message)
    window.setTimeout(() => setNotice((current) => current === message ? '' : current), 3500)
  }

  function refresh() {
    setRefreshKey((current) => current + 1)
  }

  function requestConfirmation(pending: PendingConfirmation) {
    setConfirmation(pending)
  }

  function confirmPendingAction() {
    if (!confirmation) return
    const { action } = confirmation
    setConfirmation(null)
    void Promise.resolve().then(action).catch((cause: Error) => setError(cause.message))
  }

  async function togglePushNotifications() {
    if (pushBusy || !token) return
    setPushBusy(true)
    setPushError('')
    try {
      if (pushStatus === 'enabled') {
        const registration = await navigator.serviceWorker.getRegistration('/')
        const subscription = await registration?.pushManager.getSubscription()
        if (subscription) {
          await apiRequest('/api/push/subscriptions', token, {
            method: 'DELETE',
            body: JSON.stringify({ endpoint: subscription.endpoint }),
          })
          await subscription.unsubscribe()
        }
        setPushStatus('permission-needed')
        notify('Notifikasi tugas dinonaktifkan pada perangkat ini.')
        return
      }
      if (!pushPublicKey) {
        throw new Error('Notifikasi push belum dikonfigurasi oleh administrator.')
      }
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') {
        setPushStatus(permission === 'denied' ? 'denied' : 'permission-needed')
        return
      }
      const registration = await navigator.serviceWorker.register('/sw.js')
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidKeyToBytes(pushPublicKey),
      })
      await apiRequest('/api/push/subscriptions', token, {
        method: 'POST',
        body: JSON.stringify(subscription.toJSON()),
      })
      setPushStatus('enabled')
      notify('Notifikasi penugasan aktif di perangkat ini.')
    } catch (cause) {
      setPushStatus('error')
      setPushError((cause as Error).message)
    } finally {
      setPushBusy(false)
    }
  }

  function signOut() {
    localStorage.removeItem('sipes-token')
    setToken('')
    setUser(null)
    setReports([])
    setAssignments([])
    setBuildings([])
    setVehicles([])
    setManagedUsers([])
    setDisposals([])
    setOfficialDisposal(null)
    setDisposalLocations([])
    setDriverPosition(null)
    setFocusedAssignmentId(null)
    setPushStatus('loading')
    setPushPublicKey('')
    setPushError('')
    setStats({ totalReports: 0, waiting: 0, assigned: 0, completed: 0, activeTasks: 0, verifiedDisposals: 0 })
    setActivePage('Ringkasan')
    setError('')
  }

  function acceptLogin(nextToken: string, nextUser: User) {
    localStorage.setItem('sipes-token', nextToken)
    setError('')
    setPushStatus('loading')
    setPushPublicKey('')
    setPushError('')
    setUser(nextUser)
    setToken(nextToken)
    setActivePage(nextUser.role === 'sopir_bentor' ? 'Penugasan' : 'Ringkasan')
  }

  function submitReport(form: FormData) {
    requestConfirmation({
      title: 'Kirim laporan sampah?',
      description: 'Laporan akan disimpan dan digunakan untuk pemantauan serta penugasan pengangkutan.',
      confirmLabel: 'Kirim laporan',
      action: () => saveReport(form),
    })
  }

  async function saveReport(form: FormData) {
    if (!token) return
    if (!reportPhoto) {
      setModalError('Foto kondisi sampah wajib diambil sebelum laporan dikirim.')
      return
    }
    try {
      form.set('lampiran', reportPhoto)
      const result = await apiRequest<{ assignmentWarning: string | null }>('/api/laporan', token, { method: 'POST', body: form })
      setModal(null)
      setReportPhoto(null)
      setModalError('')
      setActivePage('Laporan sampah')
      notify(result.assignmentWarning || 'Laporan berhasil disimpan.')
      refresh()
    } catch (cause) {
      setModalError((cause as Error).message)
    }
  }

  async function claimAssignment(assignmentId: string) {
    if (!token) return
    try {
      await apiRequest(`/api/penugasan/${encodeURIComponent(assignmentId)}/ambil`, token, { method: 'PATCH' })
      setFocusedAssignmentId(assignmentId)
      setActivePage('Penugasan')
      setDriverPosition(null)
      if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (position) => setDriverPosition({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
          () => setError('Lokasi GPS tidak tersedia. Rute tetap dapat dilihat, tetapi titik awal memakai lokasi kampus.'),
          { enableHighAccuracy: true, maximumAge: 30000, timeout: 10000 },
        )
      } else {
        setError('Peramban tidak mendukung GPS. Rute tetap dapat dilihat, tetapi titik awal memakai lokasi kampus.')
      }
      notify('Penugasan diambil. Peta rute dibuka dengan urutan titik yang dioptimalkan.')
      refresh()
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  async function startAssignment(assignmentId: string) {
    if (!token) return
    try {
      await apiRequest(`/api/penugasan/${encodeURIComponent(assignmentId)}/status`, token, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Dalam Perjalanan' }),
      })
      notify('Perjalanan dimulai. Posisi GPS dapat dibagikan kepada admin.')
      refresh()
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  function submitCollection(form: FormData) {
    requestConfirmation({
      title: 'Konfirmasi pengambilan sampah?',
      description: `Jumlah dan bukti pengambilan dari ${collectionDetail?.building || 'gedung'} akan disimpan.`,
      confirmLabel: 'Konfirmasi pengambilan',
      action: () => saveCollection(form),
    })
  }

  async function saveCollection(form: FormData) {
    if (!token || !collectionDetail) return
    if (!collectionPhoto) {
      setModalError('Ambil foto bukti pengambilan sebelum mengonfirmasi.')
      return
    }
    try {
      form.set('foto', collectionPhoto)
      await apiRequest(
        `/api/penugasan/${encodeURIComponent(collectionDetail.assignmentId)}/penjemputan/${encodeURIComponent(collectionDetail.detailId)}`,
        token,
        { method: 'POST', body: form },
      )
      setModal(null)
      setCollectionPhoto(null)
      setCollectionDetail(null)
      setModalError('')
      notify('Pengambilan sampah berhasil dikonfirmasi.')
      refresh()
    } catch (cause) {
      setModalError((cause as Error).message)
    }
  }

  function submitProof(form: FormData) {
    requestConfirmation({
      title: 'Selesaikan penugasan?',
      description: 'Bukti pembuangan dan lokasi GPS akan dikirim untuk verifikasi admin.',
      confirmLabel: 'Kirim bukti',
      action: () => saveProof(form),
    })
  }

  async function saveProof(form: FormData) {
    if (!token || !proofAssignment) return
    if (!proofPhoto) {
      setModalError('Ambil foto bukti pembuangan dengan kamera sebelum mengirim.')
      return
    }
    try {
      form.set('foto', proofPhoto)
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        if (!navigator.geolocation) {
          reject(new Error('Peramban ini tidak mendukung GPS.'))
          return
        }
        navigator.geolocation.getCurrentPosition(resolve, () => reject(new Error('Aktifkan izin lokasi/GPS di peramban untuk mengirim bukti.')), { enableHighAccuracy: true, timeout: 15000 })
      })
      form.append('latitude', String(position.coords.latitude))
      form.append('longitude', String(position.coords.longitude))
      await apiRequest(`/api/penugasan/${encodeURIComponent(proofAssignment)}/bukti`, token, { method: 'POST', body: form })
      setModal(null)
      setProofPhoto(null)
      setModalError('')
      notify('Bukti pembuangan dan koordinat GPS berhasil dikirim.')
      refresh()
    } catch (cause) {
      setModalError((cause as Error).message)
    }
  }

  async function verifyDisposal(disposalId: string) {
    if (!token) return
    try {
      await apiRequest(`/api/pembuangan/${encodeURIComponent(disposalId)}/verifikasi`, token, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Terverifikasi' }),
      })
      notify('Bukti pembuangan berhasil diverifikasi.')
      refresh()
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  async function rejectDisposal(disposalId: string, note: string) {
    if (!token) throw new Error('Sesi berakhir. Silakan masuk kembali.')
    await apiRequest(`/api/pembuangan/${encodeURIComponent(disposalId)}/verifikasi`, token, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'Ditolak', catatan: note }),
    })
    notify('Bukti ditolak. Sopir dapat memperbarui bukti pembuangan.')
    refresh()
  }

  async function saveProfile(details: { name: string; phone: string; currentPassword: string; newPassword: string }) {
    if (!token) return
    try {
      const { user: updatedUser } = await apiRequest<{ user: User }>('/api/auth/profile', token, {
        method: 'PATCH',
        body: JSON.stringify(details),
      })
      setUser(updatedUser)
      notify('Profil berhasil diperbarui.')
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  async function uploadProfilePhoto(photo: File) {
    if (!token) return
    const form = new FormData()
    form.set('foto', photo)
    const { user: updatedUser } = await apiRequest<{ user: User }>('/api/auth/profile/photo', token, {
      method: 'POST',
      body: form,
    })
    setUser(updatedUser)
    notify('Foto profil berhasil diperbarui.')
  }

  async function updateUserAccess(id: string, role: UserRole, status: 'aktif' | 'ditolak') {
    if (!token) return
    try {
      await apiRequest(`/api/admin/users/${encodeURIComponent(id)}/access`, token, {
        method: 'PATCH',
        body: JSON.stringify({ role, status }),
      })
      notify(status === 'aktif' ? 'Pendaftaran pengguna disetujui.' : 'Pendaftaran pengguna ditolak.')
      refresh()
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  async function saveManagedUser(id: string | null, details: ManagedUserInput) {
    if (!token) throw new Error('Sesi berakhir. Silakan masuk kembali.')
    await apiRequest(id ? `/api/admin/users/${encodeURIComponent(id)}` : '/api/admin/users', token, {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(details),
    })
    notify(id ? 'Data pengguna berhasil diperbarui.' : 'Akun pengguna berhasil ditambahkan.')
    refresh()
  }

  async function deleteManagedUser(id: string) {
    if (!token) throw new Error('Sesi berakhir. Silakan masuk kembali.')
    await apiRequest(`/api/admin/users/${encodeURIComponent(id)}`, token, { method: 'DELETE' })
    notify('Akun pengguna dihapus; riwayat operasional tetap dipertahankan.')
    refresh()
  }

  async function saveVehicle(id: string | null, details: VehicleInput) {
    if (!token) throw new Error('Sesi berakhir. Silakan masuk kembali.')
    await apiRequest(id ? `/api/armada/${encodeURIComponent(id)}` : '/api/armada', token, {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify({
        id_pemilik: details.id_pemilik,
        plateNumber: details.plat_nomor,
        capacity: details.kapasitas_maks_kantong,
        status_operasional: details.status_operasional,
      }),
    })
    notify(id ? 'Data armada berhasil diperbarui.' : 'Armada berhasil ditambahkan.')
    refresh()
  }

  async function deleteVehicle(id: string) {
    if (!token) throw new Error('Sesi berakhir. Silakan masuk kembali.')
    const result = await apiRequest<{ message: string }>(`/api/armada/${encodeURIComponent(id)}`, token, { method: 'DELETE' })
    notify(result.message)
    refresh()
  }

  async function deleteOwnAccount(password: string) {
    if (!token) throw new Error('Sesi berakhir. Silakan masuk kembali.')
    await apiRequest('/api/auth/account', token, {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    })
    signOut()
  }

  if (sessionLoading) return <div className="session-loading"><span className="loading-spinner" />Memeriksa sesi SIPS...</div>
  if (!user || !token) return <LoginPage onLogin={acceptLogin} initialError={error} />

  const roleName = user.role === 'admin' ? 'Administrator' : user.role === 'sopir_bentor' ? 'Sopir bentor' : 'Petugas gedung'
  const navItems = allPages.filter((page) => page.roles.includes(user.role))
  const mapBuildings: MapBuilding[] = buildings.map((building) => ({
    ...building,
    laporan_sampah: reports.filter((report) => report.buildingId === building.id_gedung).slice(0, 1).map((report) => ({
      jumlah_kantong: report.bags,
      kondisi_sampah: report.condition === 'Hampir penuh' ? 'Hampir Penuh' : report.condition,
      status_laporan: report.status,
    })),
  }))
  const proofAssignmentData = assignments.find((assignment) => assignment.id_penugasan === proofAssignment)
  const proofDisposal = proofAssignmentData
    ? resolveAssignmentDisposal(proofAssignmentData, disposalLocations, officialDisposal)
    : null

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`}>
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setActivePage('Ringkasan') }}>
          <span className="brand-mark"><img className="brand-logo" src="/unand-logo.png" alt="Logo Universitas Andalas" /></span>
          <span className="brand-copy"><strong>sips<span>.</span></strong><small>UNIVERSITAS ANDALAS</small></span>
        </a>
        <div className="workspace-label">MENU UTAMA</div>
        <nav className="main-nav" aria-label="Navigasi utama">
          {navItems.map(({ label, icon: Icon }) => (
            <button key={label} className={`nav-item ${activePage === label ? 'nav-active' : ''}`} onClick={() => { setActivePage(label); setMobileNavOpen(false) }}>
              <Icon size={18} strokeWidth={1.9} /><span>{label}</span>
              {label === 'Laporan sampah' && stats.waiting > 0 && <span className="nav-count">{stats.waiting}</span>}
            </button>
          ))}
        </nav>
        <div className="workspace-label tools-label">AKUN</div>
        <button className={`nav-item ${activePage === 'Profil saya' ? 'nav-active' : ''}`} onClick={() => { setActivePage('Profil saya'); setMobileNavOpen(false) }}><UserRound size={18} /><span>Profil saya</span></button>
        <button className={`nav-item ${activePage === 'Pusat bantuan' ? 'nav-active' : ''}`} onClick={() => { setActivePage('Pusat bantuan'); setMobileNavOpen(false) }}><CircleHelp size={18} /><span>Pusat bantuan</span></button>
        <div className="sidebar-bottom">
          <button className="profile" onClick={() => setActivePage('Profil saya')}><UserAvatar key={user.profilePhoto || 'no-photo'} user={user} /><span className="profile-copy"><strong>{user.name}</strong><small>{roleName}</small></span></button>
          <button className="nav-item signout-button" onClick={signOut}><LogOut size={17} /><span>Keluar</span></button>
        </div>
      </aside>
      {mobileNavOpen && <button className="sidebar-scrim" aria-label="Tutup navigasi" onClick={() => setMobileNavOpen(false)} />}

      <main className="main-panel">
        <header className="topbar">
          <button className="mobile-menu" aria-label="Buka navigasi" onClick={() => setMobileNavOpen(true)}><Menu size={21} /></button>
          <div className="breadcrumb"><span>Workspace</span><ChevronRight size={14} /><strong>{activePage}</strong></div>
          <div className="topbar-actions"><span className="campus-status"><span /> Sistem terhubung</span>
            {user.role === 'sopir_bentor' && <div className="push-controls">
              <button
                className={`push-button ${pushStatus === 'enabled' ? 'push-button-enabled' : ''}`}
                onClick={() => requestConfirmation({
                  title: pushStatus === 'enabled' ? 'Nonaktifkan notifikasi tugas?' : 'Aktifkan notifikasi tugas?',
                  description: pushStatus === 'enabled'
                    ? 'Perangkat ini tidak lagi menerima pemberitahuan penugasan.'
                    : 'Perangkat ini akan menerima pemberitahuan saat ada penugasan.',
                  confirmLabel: pushStatus === 'enabled' ? 'Nonaktifkan' : 'Aktifkan notifikasi',
                  action: togglePushNotifications,
                })}
                disabled={pushBusy || !browserSupportsPush || ['loading', 'disabled', 'denied'].includes(pushStatus)}
                title={pushError || (pushStatus === 'denied' ? 'Izinkan notifikasi dari pengaturan browser.' : undefined)}
              >
                <BellRing size={16} />
                <span>{pushBusy ? 'Memproses...' : pushStatus === 'enabled' ? 'Notifikasi aktif' : pushStatus === 'disabled' ? 'Push belum dikonfigurasi' : !browserSupportsPush ? 'Push tidak didukung' : pushStatus === 'denied' ? 'Izin notifikasi ditolak' : 'Aktifkan notifikasi tugas'}</span>
              </button>
              {pushError && <span className="push-error" role="status">{pushError}</span>}
            </div>}
            <button className="top-profile" onClick={() => setActivePage('Profil saya')}><UserAvatar key={user.profilePhoto || 'no-photo'} user={user} small /><span>{user.name}</span><UserRound size={15} /></button></div>
        </header>
        <div className="page-content">
          <section className={`page-heading ${activePage === 'Ringkasan' ? 'page-heading-dashboard' : ''}`}>
            <div><div className="eyebrow"><span className="eyebrow-line" /> SIPS UNAND <span className="eyebrow-dot">/</span> {roleName.toUpperCase()}</div>
              <h1>{activePage === 'Ringkasan' ? <>Pengelolaan kampus,<br className="title-break" /> <span>lebih terpantau.</span></> : activePage === 'Peta kampus' ? <>Peta operasional<br /><span>kampus Unand.</span></> : activePage}</h1>
              <p>{activePage === 'Ringkasan' ? `Selamat datang, ${user.name}. ${user.role === 'sopir_bentor' ? 'Lihat dan selesaikan tugas pengangkutan Anda.' : 'Berikut pembaruan operasional kampus.'}` : pageDescription(activePage)}</p>
            </div>
            <div className="heading-actions"><div className="date-chip"><Clock3 size={15} /><span>{todayLabel}</span></div>
              {user.role === 'petugas_gedung' && activePage === 'Laporan sampah' && <button className="primary-button" onClick={() => { setModalError(''); setModal('report') }}><Plus size={17} /> Buat laporan</button>}
            </div>
          </section>

          {error && <div className="error-banner" role="alert"><CircleHelp size={17} /><span>{error}</span><button aria-label="Tutup pesan error" onClick={() => setError('')}><X size={15} /></button></div>}
          {activePage === 'Ringkasan' && <Dashboard user={user} reports={reports} assignments={assignments} stats={stats} onNavigate={setActivePage} onOpenAttachment={(preview) => setAttachmentPreview(preview)} onCreateReport={() => { setModalError(''); setModal('report') }} />}
          {activePage === 'Laporan sampah' && <ReportsPage user={user} reports={filteredReports} search={search} statusFilter={statusFilter} onSearch={setSearch} onStatusFilter={setStatusFilter} onRefresh={refresh} onOpenAttachment={(preview) => setAttachmentPreview(preview)} onCreate={() => { setModalError(''); setModal('report') }} />}
          {activePage === 'Penugasan' && <AssignmentsPage
            user={user}
            assignments={assignments}
            buildings={mapBuildings}
            officialDisposal={officialDisposal}
            disposalLocations={disposalLocations}
            driverPosition={driverPosition}
            focusedAssignmentId={focusedAssignmentId}
            onSelectAssignment={setFocusedAssignmentId}
            onError={setError}
            onClaim={(id) => requestConfirmation({
              title: 'Ambil penugasan?',
              description: 'Penugasan ini akan menjadi tanggung jawab Anda.',
              confirmLabel: 'Ambil penugasan',
              action: () => claimAssignment(id),
            })}
            onStart={(id) => requestConfirmation({
              title: 'Jalankan penugasan?',
              description: 'Status penugasan akan berubah menjadi dalam perjalanan dan posisi GPS dapat dibagikan kepada admin.',
              confirmLabel: 'Mulai perjalanan',
              action: () => startAssignment(id),
            })}
            onCollect={(assignmentId, detailId, building) => {
              setCollectionDetail({ assignmentId, detailId, building })
              setCollectionPhoto(null)
              setModalError('')
              setModal('collection')
            }}
            onProof={(id) => { setProofAssignment(id); setProofPhoto(null); setModalError(''); setModal('proof') }}
            onOpenAttachment={(preview) => setAttachmentPreview(preview)}
          />}
          {activePage === 'Armada' && user.role === 'admin' && <FleetPage
            vehicles={vehicles}
            users={managedUsers.filter((item) => item.role === 'sopir_bentor' && item.status !== 'dihapus')}
            onSave={saveVehicle}
            onDelete={(id) => requestConfirmation({
              title: 'Hapus armada?',
              description: 'Armada yang belum memiliki riwayat akan dihapus. Jika sudah pernah digunakan, armada dinonaktifkan agar riwayat penugasannya tetap tersimpan.',
              confirmLabel: 'Hapus armada',
              action: () => deleteVehicle(id),
              dangerous: true,
            })}
          />}
          {activePage === 'Peta kampus' && <MapPage buildings={mapBuildings} disposalLocations={disposalLocations} />}
          {activePage === 'Riwayat' && <HistoryPage user={user} disposals={disposals} reports={reports.filter((report) => report.status === 'Selesai')} onVerify={(id) => requestConfirmation({
            title: 'Verifikasi bukti pembuangan?',
            description: 'Status bukti ini akan ditandai terverifikasi.',
            confirmLabel: 'Verifikasi',
            action: () => verifyDisposal(id),
          })} onReject={(id, note) => rejectDisposal(id, note)} onOpenAttachment={(preview) => setAttachmentPreview(preview)} />}
          {activePage === 'Pengguna' && user.role === 'admin' && <UsersPage users={managedUsers} currentUserId={user.id} onSave={saveManagedUser} onDelete={(id) => requestConfirmation({
            title: 'Hapus akun pengguna?',
            description: 'Identitas akun akan dianonimkan, akses dinonaktifkan, dan data laporan maupun riwayat operasional tetap disimpan.',
            confirmLabel: 'Hapus akun',
            action: () => deleteManagedUser(id),
            dangerous: true,
          })} onUpdateAccess={(id, role, status) => requestConfirmation({
            title: status === 'aktif' ? 'Setujui pengguna?' : 'Tolak pendaftaran pengguna?',
            description: status === 'aktif'
              ? 'Pengguna akan diberi akses SIPS dengan peran yang dipilih.'
              : 'Pendaftaran pengguna akan ditolak dan akses tidak diberikan.',
            confirmLabel: status === 'aktif' ? 'Setujui pengguna' : 'Tolak pendaftaran',
            action: () => updateUserAccess(id, role, status),
            dangerous: status === 'ditolak',
          })} />}
          {activePage === 'Profil saya' && <ProfilePage user={user} onDeleteAccount={deleteOwnAccount} onSave={(details) => requestConfirmation({
            title: 'Simpan perubahan profil?',
            description: 'Nama, nomor kontak, atau kata sandi akun akan diperbarui.',
            confirmLabel: 'Simpan perubahan',
            action: () => saveProfile(details),
          })} onUploadPhoto={uploadProfilePhoto} />}
          {activePage === 'Pusat bantuan' && <HelpPage />}
          <footer className="page-footer"><span><span className="footer-leaf"><Leaf size={13} /></span> SIPS UNAND <span className="footer-separator">·</span> Mendukung Green Campus</span><span>Terhubung ke database lokal <span className="footer-live-dot" /> <strong>Aktif</strong></span></footer>
        </div>
      </main>

      {notice && <div className="toast"><CheckCircle2 size={18} />{notice}<button aria-label="Tutup" onClick={() => setNotice('')}><X size={15} /></button></div>}
      {modal === 'report' && <ReportModal buildings={buildings} photo={reportPhoto} onPhotoChange={setReportPhoto} error={modalError} onClose={() => { setModal(null); setReportPhoto(null); setModalError('') }} onSubmit={submitReport} closeOnEscape={!confirmation} />}
      {modal === 'collection' && collectionDetail && <CollectionModal building={collectionDetail.building} photo={collectionPhoto} onPhotoChange={setCollectionPhoto} error={modalError} onClose={() => { setModal(null); setCollectionPhoto(null); setCollectionDetail(null); setModalError('') }} onSubmit={submitCollection} closeOnEscape={!confirmation} />}
      {modal === 'proof' && <ProofModal photo={proofPhoto} officialDisposal={proofDisposal} onPhotoChange={setProofPhoto} error={modalError} onClose={() => { setModal(null); setProofPhoto(null); setModalError('') }} onSubmit={submitProof} closeOnEscape={!confirmation} />}
      {confirmation && <ConfirmationModal confirmation={confirmation} onCancel={() => setConfirmation(null)} onConfirm={confirmPendingAction} />}
      {attachmentPreview && <AttachmentPreviewModal preview={attachmentPreview} onClose={() => setAttachmentPreview(null)} />}
    </div>
  )
}

function pageDescription(page: Page) {
  const descriptions: Record<Page, string> = {
    Ringkasan: 'Pantau kegiatan pengelolaan sampah kampus.',
    'Laporan sampah': 'Kelola laporan kondisi sampah di seluruh area kampus.',
    Penugasan: 'Pantau atau laksanakan pengangkutan sampah.',
    Armada: 'Lihat kesiapan armada bentor.',
    'Peta kampus': 'Lihat sebaran gedung, TPS, dan kondisi laporan secara geografis.',
    Riwayat: 'Telusuri aktivitas pengangkutan dan verifikasi pembuangan.',
    Pengguna: 'Tinjau pendaftaran dan atur hak akses pengguna SIPS.',
    'Profil saya': 'Perbarui informasi pribadi dan kata sandi akun Anda.',
    'Pusat bantuan': 'Panduan singkat dan kontak bantuan SIPS UNAND.',
  }
  return descriptions[page]
}

function LoginPage({ onLogin, initialError }: { onLogin: (token: string, user: User) => void; initialError: string }) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [role, setRole] = useState<'petugas_gedung' | 'sopir_bentor'>('petugas_gedung')
  const [plateNumber, setPlateNumber] = useState('')
  const [capacity, setCapacity] = useState('10')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(false)
  const [confirmRegistration, setConfirmRegistration] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mode === 'register') {
      setConfirmRegistration(true)
      return
    }
    setLoading(true)
    setError('')
    try {
      const response = await apiRequest<{ token: string; user: User }>('/api/auth/login', undefined, {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      })
      onLogin(response.token, response.user)
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setLoading(false)
    }
  }

  async function register() {
    setConfirmRegistration(false)
    setLoading(true)
    setError('')
    try {
      const response = await apiRequest<{ message: string }>('/api/auth/register', undefined, {
        method: 'POST',
        body: JSON.stringify({
          username,
          password,
          name,
          phone,
          role,
          ...(role === 'sopir_bentor' ? { vehicle: { plateNumber, capacity: Number(capacity) } } : {}),
        }),
      })
      setSuccess(response.message)
      setMode('login')
      setPassword('')
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setLoading(false)
    }
  }

  return <main className="login-screen">
    <section className="login-brand-panel"><div className="login-brand"><span className="brand-mark"><img className="brand-logo" src="/unand-logo.png" alt="Logo Universitas Andalas" /></span><span className="brand-copy"><strong>sips<span>.</span></strong><small>UNIVERSITAS ANDALAS</small></span></div>
      <div className="login-message"><span className="login-eyebrow"><Leaf size={14} /> GREEN CAMPUS INITIATIVE</span><h1>Kelola sampah.<br /><span>Jaga lingkungan.</span></h1><p>Platform terpadu untuk memantau proses pengumpulan, pengangkutan, hingga pembuangan akhir sampah kampus.</p>
        <div className="login-feature"><span><MapPin size={17} /></span><div><strong>Terpantau secara geografis</strong><small>Titik TPS dan operasional kampus dalam satu peta.</small></div></div>
        <div className="login-feature"><span><ShieldCheck size={17} /></span><div><strong>Tercatat dan terverifikasi</strong><small>Dokumentasi bukti untuk setiap aktivitas pengangkutan.</small></div></div>
      </div><div className="login-campus-caption"><span /> UNIVERSITAS ANDALAS <i>·</i> PADANG, SUMATERA BARAT</div>
    </section>
    <section className="login-form-panel"><div className="login-form-wrap"><div className="login-mobile-brand"><span className="brand-mark"><img className="brand-logo" src="/unand-logo.png" alt="Logo Universitas Andalas" /></span><span className="brand-copy"><strong>sips<span>.</span></strong><small>UNIVERSITAS ANDALAS</small></span></div>
      <span className="login-form-kicker">{mode === 'login' ? 'SELAMAT DATANG KEMBALI' : 'PENDAFTARAN PENGGUNA'}</span><h2>{mode === 'login' ? 'Masuk ke SIPS' : 'Daftar akun SIPS'}</h2><p className="login-subtitle">{mode === 'login' ? 'Masukkan akun untuk melanjutkan ke ruang kerja Anda.' : 'Pendaftaran ditinjau admin; sopir mendaftarkan armadanya bersama akun.'}</p>
      {(error || initialError) && <div className="login-error" role="alert">{error || initialError}</div>}
      {success && <div className="login-success" role="status">{success}</div>}
      <form onSubmit={submit} className="login-form">
        {mode === 'register' && <>
          <label>Nama lengkap<input autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Nama sesuai identitas" required maxLength={100} /></label>
          <label>Nomor kontak<input autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Contoh: 081234567890" required maxLength={20} /></label>
        </>}
        <label>Nama pengguna<input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="Contoh: nama.pengguna" required minLength={3} maxLength={50} /></label>
        {mode === 'register' && <label>Peran yang diajukan<select value={role} onChange={(event) => setRole(event.target.value as 'petugas_gedung' | 'sopir_bentor')}><option value="petugas_gedung">Petugas gedung</option><option value="sopir_bentor">Sopir bentor</option></select></label>}
        {mode === 'register' && role === 'sopir_bentor' && <>
          <label>Nomor plat armada<input value={plateNumber} onChange={(event) => setPlateNumber(event.target.value.toUpperCase())} placeholder="Contoh: BA 1234 AB" required minLength={3} maxLength={20} /></label>
          <label>Kapasitas maksimal (kantong)<input type="number" value={capacity} onChange={(event) => setCapacity(event.target.value)} min={1} max={20} required /></label>
        </>}
        <label>Kata sandi<input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={mode === 'login' ? 'Masukkan kata sandi' : 'Minimal 8 karakter'} required minLength={mode === 'register' ? 8 : undefined} /></label>
        <button type="submit" className="primary-button login-submit" disabled={loading}>{loading ? 'Memproses...' : mode === 'login' ? <>Masuk ke akun <ArrowRight size={16} /></> : <>Kirim pendaftaran <ArrowRight size={16} /></>}</button>
      </form>
      <button type="button" className="login-mode-toggle" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); setSuccess('') }}>
        {mode === 'login' ? 'Belum punya akun? Daftar di sini' : 'Sudah punya akun? Kembali masuk'}
      </button>
      <figure className="login-campus-art"><img src="/unand-campus-photo.png" alt="Pemandangan kampus Universitas Andalas di Limau Manis" /><figcaption>Universitas Andalas <span>·</span> Limau Manis</figcaption></figure>
      <div className="login-footer">SIPS UNAND <span>·</span> Sistem Informasi Pengelolaan Sampah</div>
    </div></section>
    {confirmRegistration && <ConfirmationModal
      confirmation={{
        title: 'Kirim pendaftaran akun?',
        description: role === 'sopir_bentor'
          ? 'Data akun dan armada akan dikirim bersama untuk ditinjau administrator.'
          : 'Data pendaftaran akan dikirim untuk ditinjau administrator sebelum akun dapat digunakan.',
        confirmLabel: 'Kirim pendaftaran',
      }}
      onCancel={() => setConfirmRegistration(false)}
      onConfirm={() => void register()}
    />}
  </main>
}

function UsersPage({ users, currentUserId, onSave, onDelete, onUpdateAccess }: {
  users: ManagedUser[]
  currentUserId: string
  onSave: (id: string | null, details: ManagedUserInput) => Promise<void>
  onDelete: (id: string) => void
  onUpdateAccess: (id: string, role: UserRole, status: 'aktif' | 'ditolak') => void
}) {
  const [selectedRoles, setSelectedRoles] = useState<Record<string, UserRole>>({})
  const [editor, setEditor] = useState<ManagedUser | null | undefined>(undefined)
  const pendingUsers = users.filter((item) => item.status === 'menunggu')
  return <section className="account-page">
    <div className="panel account-summary"><span className="stat-icon stat-green"><Users size={19} /></span><div><strong>{pendingUsers.length} pendaftaran menunggu</strong><p>Tinjau peran yang diajukan dan berikan akses yang sesuai sebelum pengguna dapat masuk.</p></div></div>
    <div className="panel page-table-panel">
      <div className="table-toolbar"><div><h2>Pengguna terdaftar</h2><p>{users.length} akun tersimpan dalam SIPS.</p></div><button className="primary-button" onClick={() => setEditor(null)}><Plus size={16} /> Tambah pengguna</button></div>
      <div className="table-scroll"><table><thead><tr><th>PENGGUNA</th><th>KONTAK</th><th>PERAN</th><th>STATUS</th><th>ARMADA</th><th>PENDAFTARAN</th><th>AKSI ADMIN</th></tr></thead><tbody>
        {users.map((item) => <tr key={item.id}>
          <td><strong>{item.name}</strong><small>@{item.username}</small></td>
          <td>{item.phone}</td>
          <td>{item.status === 'menunggu' && item.role !== 'admin'
            ? <select className="user-role-select" aria-label={`Peran ${item.name}`} value={selectedRoles[item.id] || item.role} onChange={(event) => setSelectedRoles((roles) => ({ ...roles, [item.id]: event.target.value as UserRole }))}><option value="petugas_gedung">Petugas gedung</option><option value="sopir_bentor">Sopir bentor</option></select>
            : item.role === 'admin' ? 'Administrator' : item.role === 'sopir_bentor' ? 'Sopir bentor' : 'Petugas gedung'}</td>
          <td><span className={`user-status status-${item.status}`}>{item.status === 'aktif' ? 'Aktif' : item.status === 'menunggu' ? 'Menunggu' : item.status === 'dihapus' ? 'Dihapus' : 'Ditolak'}</span></td>
          <td>{item.vehicles.length ? item.vehicles.map((vehicle) => vehicle.plat_nomor).join(', ') : '—'}</td>
          <td>{new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium' }).format(new Date(item.createdAt))}</td>
          <td><div className="user-review-actions">
            {item.status === 'menunggu' && item.role !== 'admin' && <><button className="table-action-button" onClick={() => onUpdateAccess(item.id, selectedRoles[item.id] || item.role, 'aktif')}>Setujui</button><button className="user-reject-button" onClick={() => onUpdateAccess(item.id, selectedRoles[item.id] || item.role, 'ditolak')}>Tolak</button></>}
            {item.id !== currentUserId && item.status !== 'dihapus' && <><button className="table-action-button" onClick={() => setEditor(item)}>Ubah</button><button className="user-reject-button" onClick={() => onDelete(item.id)}>Hapus</button></>}
          </div></td>
        </tr>)}
      </tbody></table>
      {users.length === 0 && <div className="empty-state"><Users size={22} /><strong>Belum ada data pengguna</strong><span>Daftar akun akan tampil di sini.</span></div>}</div>
    </div>
    {editor !== undefined && <ManagedUserForm user={editor || undefined} onSave={onSave} onClose={() => setEditor(undefined)} />}
  </section>
}

function ManagedUserForm({ user, onSave, onClose }: {
  user?: ManagedUser
  onSave: (id: string | null, details: ManagedUserInput) => Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await onSave(user?.id || null, {
        username: String(form.get('username') || ''),
        name: String(form.get('name') || ''),
        phone: String(form.get('phone') || ''),
        role: String(form.get('role') || 'petugas_gedung') as UserRole,
        status: String(form.get('status') || 'menunggu') as ManagedUserInput['status'],
        password: String(form.get('password') || ''),
      })
      onClose()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return <ModalShell title={user ? 'Ubah data pengguna' : 'Tambah pengguna'} description="Kelola akun dan hak akses pengguna SIPS." icon={Users} onClose={onClose} closeOnEscape={!busy}>
    <form className="admin-form" onSubmit={(event) => void submit(event)}>
      {error && <div className="login-error" role="alert">{error}</div>}
      <label>Nama lengkap<input name="name" defaultValue={user?.name} required minLength={2} maxLength={100} /></label>
      <label>Nama pengguna<input name="username" defaultValue={user?.username} required minLength={3} maxLength={50} pattern="[a-zA-Z0-9._-]+" /></label>
      <label>Nomor kontak<input name="phone" defaultValue={user?.phone} required minLength={6} maxLength={20} /></label>
      <label>{user ? 'Kata sandi baru (opsional)' : 'Kata sandi'}<input name="password" type="password" required={!user} minLength={user ? undefined : 8} maxLength={200} autoComplete="new-password" /></label>
      <label>Peran<select name="role" defaultValue={user?.role || 'petugas_gedung'}><option value="admin">Administrator</option><option value="petugas_gedung">Petugas gedung</option><option value="sopir_bentor">Sopir bentor</option></select></label>
      <label>Status akun<select name="status" defaultValue={user?.status === 'dihapus' ? 'menunggu' : user?.status || 'aktif'}><option value="aktif">Aktif</option><option value="menunggu">Menunggu</option><option value="ditolak">Ditolak</option></select></label>
      <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Batal</button><button type="submit" className="primary-button" disabled={busy}>{busy ? 'Menyimpan...' : user ? 'Simpan perubahan' : 'Tambah akun'}</button></div>
    </form>
  </ModalShell>
}

function UserAvatar({ user, small = false, className = '' }: { user: User; small?: boolean; className?: string }) {
  const [imageFailed, setImageFailed] = useState(false)
  const initials = user.name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase()
  return <span className={`avatar ${small ? 'avatar-small' : ''} ${className}`}>
    {user.profilePhoto && !imageFailed
      ? <img className="avatar-image" src={apiUrl(user.profilePhoto)} alt="" onError={() => setImageFailed(true)} />
      : initials}
  </span>
}

function ProfilePage({ user, onSave, onUploadPhoto, onDeleteAccount }: {
  user: User
  onSave: (details: { name: string; phone: string; currentPassword: string; newPassword: string }) => void
  onUploadPhoto: (photo: File) => Promise<void>
  onDeleteAccount: (password: string) => Promise<void>
}) {
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoPreview, setPhotoPreview] = useState('')
  const [photoError, setPhotoError] = useState('')
  const [photoBusy, setPhotoBusy] = useState(false)
  const [confirmPhotoUpload, setConfirmPhotoUpload] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const photoInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!photoPreview) return
    return () => URL.revokeObjectURL(photoPreview)
  }, [photoPreview])

  async function uploadPhoto() {
    if (!photo) return
    setPhotoBusy(true)
    setPhotoError('')
    try {
      await onUploadPhoto(photo)
      setPhoto(null)
      setPhotoPreview('')
      if (photoInput.current) photoInput.current.value = ''
    } catch (cause) {
      setPhotoError((cause as Error).message)
    } finally {
      setPhotoBusy(false)
    }
  }

  function choosePhoto(file?: File) {
    if (!file) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setPhotoError('Pilih foto berformat JPG, PNG, atau WebP.')
      return
    }
    if (file.size > 4 * 1024 * 1024) {
      setPhotoError('Ukuran foto maksimal 4 MB.')
      return
    }
    setPhotoError('')
    setPhoto(file)
    setPhotoPreview(URL.createObjectURL(file))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    onSave({
      name: String(form.get('name') || ''),
      phone: String(form.get('phone') || ''),
      currentPassword: String(form.get('currentPassword') || ''),
      newPassword: String(form.get('newPassword') || ''),
    })
  }
  async function submitDelete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setDeleteBusy(true)
    setDeleteError('')
    try {
      await onDeleteAccount(String(form.get('deletePassword') || ''))
    } catch (cause) {
      setDeleteError((cause as Error).message)
    } finally {
      setDeleteBusy(false)
    }
  }
  const roleName = user.role === 'admin' ? 'Administrator' : user.role === 'sopir_bentor' ? 'Sopir bentor' : 'Petugas gedung'
  return <section className="panel profile-settings">
    <div className="profile-settings-heading">
      <div className="profile-photo-control">
        <button type="button" className="profile-photo-button" onClick={() => photoInput.current?.click()} aria-label="Pilih foto profil">
          {photoPreview
            ? <span className="avatar profile-settings-avatar"><img className="avatar-image" src={photoPreview} alt="Pratinjau foto profil" /></span>
            : <UserAvatar key={user.profilePhoto || 'no-photo'} user={user} className="profile-settings-avatar" />}
          <span className="profile-photo-edit"><Camera size={14} /></span>
        </button>
        <input ref={photoInput} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => choosePhoto(event.target.files?.[0])} />
        <span className="profile-photo-hint">Foto profil</span>
      </div>
      <div className="profile-identity"><h2>{user.name}</h2><p>{roleName} · @{user.username}</p>
        {photo && <div className="profile-photo-actions"><span>{photo.name}</span><button type="button" className="secondary-button" onClick={() => setConfirmPhotoUpload(true)} disabled={photoBusy}>{photoBusy ? 'Mengunggah...' : 'Simpan foto'}</button></div>}
        {photoError && <p className="profile-photo-error" role="alert">{photoError}</p>}
      </div>
    </div>
    <form className="settings-form" onSubmit={submit}>
      <label>Nama lengkap<input name="name" defaultValue={user.name} required minLength={2} maxLength={100} /></label>
      <label>Nama pengguna<input value={user.username} disabled /></label>
      <label>Nomor kontak<input name="phone" defaultValue={user.phone} required minLength={6} maxLength={20} /></label>
      <div className="settings-divider"><strong>Ubah kata sandi</strong><span>Kosongkan jika tidak ingin mengganti kata sandi.</span></div>
      <label>Kata sandi saat ini<input name="currentPassword" type="password" autoComplete="current-password" /></label>
      <label>Kata sandi baru<input name="newPassword" type="password" autoComplete="new-password" minLength={8} /></label>
      <button className="primary-button" type="submit"><Check size={16} /> Simpan perubahan</button>
    </form>
    <div className="danger-zone">
      <div><strong>Hapus akun</strong><span>Akun Anda akan dianonimkan, sementara riwayat operasional tetap disimpan.</span></div>
      <button type="button" className="danger-button" onClick={() => { setDeleteError(''); setConfirmDelete(true) }}>Hapus akun saya</button>
    </div>
    {confirmPhotoUpload && photo && <ConfirmationModal
      confirmation={{
        title: 'Simpan foto profil?',
        description: 'Foto yang dipilih akan menggantikan foto profil saat ini.',
        confirmLabel: 'Simpan foto',
      }}
      onCancel={() => setConfirmPhotoUpload(false)}
      onConfirm={() => { setConfirmPhotoUpload(false); void uploadPhoto() }}
    />}
    {confirmDelete && <ModalShell title="Konfirmasi penghapusan akun" description="Penghapusan tidak dapat dibatalkan. Masukkan kata sandi untuk mengonfirmasi." icon={ShieldCheck} onClose={() => setConfirmDelete(false)} closeOnEscape={!deleteBusy}>
      <form className="admin-form" onSubmit={(event) => void submitDelete(event)}>
        {deleteError && <div className="login-error" role="alert">{deleteError}</div>}
        <label>Kata sandi saat ini<input name="deletePassword" type="password" autoComplete="current-password" required /></label>
        <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setConfirmDelete(false)} disabled={deleteBusy}>Batal</button><button type="submit" className="danger-button" disabled={deleteBusy}>{deleteBusy ? 'Menghapus...' : 'Hapus akun saya'}</button></div>
      </form>
    </ModalShell>}
  </section>
}

function HelpPage() {
  return <section className="help-center">
    <div className="panel help-intro"><span className="stat-icon stat-green"><CircleHelp size={20} /></span><div><h2>Butuh bantuan?</h2><p>Gunakan panduan berikut untuk memulai. Untuk bantuan akses akun, hubungi administrator SIPS UNAND.</p></div></div>
    <div className="help-card-grid">
      <article className="panel help-card"><span className="intro-icon"><Users size={19} /></span><h3>Akun dan akses</h3><p>Pendaftaran baru harus disetujui admin. Perbarui nama, kontak, kata sandi, dan foto profil dari halaman Profil saya. Foto menerima JPG, PNG, atau WebP hingga 4 MB.</p></article>
      <article className="panel help-card"><span className="intro-icon"><FileText size={19} /></span><h3>Laporan sampah</h3><p>Petugas gedung dapat membuat laporan berisi lokasi, jumlah kantong, kondisi sampah, catatan, dan foto bukti.</p></article>
      <article className="panel help-card"><span className="intro-icon"><Truck size={19} /></span><h3>Pengangkutan</h3><p>Sopir mengambil tugas yang tersedia, mencatat bukti penjemputan, lalu mengirim bukti pembuangan dengan GPS aktif.</p></article>
      <article className="panel help-card"><span className="intro-icon"><MapPin size={19} /></span><h3>Peta dan lokasi</h3><p>Izinkan akses lokasi saat menjalankan tugas. Peta satelit dan peta jalan membutuhkan koneksi internet; gunakan pemilih layer di pojok kanan atas peta untuk berganti tampilan.</p></article>
    </div>
    <div className="panel help-contact"><strong>Kontak pengelola</strong><p>Hubungi administrator atau unit kebersihan kampus Universitas Andalas untuk kendala akun dan penggunaan SIPS.</p></div>
  </section>
}

function Dashboard({ user, reports, assignments, stats, onNavigate, onOpenAttachment, onCreateReport }: { user: User; reports: Report[]; assignments: ApiAssignment[]; stats: DashboardStats; onNavigate: (page: Page) => void; onOpenAttachment: (preview: AttachmentPreview) => void; onCreateReport: () => void }) {
  return <>
    <section className="stats-grid">
      <StatCard icon={FileText} label={user.role === 'petugas_gedung' ? 'Laporan saya' : 'Total laporan'} value={stats.totalReports} color="green" caption="tercatat di sistem" />
      <StatCard icon={Clock3} label="Menunggu akumulasi" value={stats.waiting} color="orange" caption="laporan menunggu muatan 80%" />
      <StatCard icon={Truck} label={user.role === 'sopir_bentor' ? 'Tugas aktif saya' : 'Dalam pengangkutan'} value={user.role === 'sopir_bentor' ? assignments.filter((assignment) => assignment.sopir?.id_pengguna === user.id && !['Terverifikasi', 'Menunggu Verifikasi'].includes(assignment.status_tugas)).length : stats.activeTasks} color="blue" caption="penugasan aktif" />
      <StatCard icon={ShieldCheck} label="Selesai ditangani" value={user.role === 'admin' ? stats.verifiedDisposals : stats.completed} color="purple" caption={user.role === 'admin' ? 'pembuangan terverifikasi' : 'laporan selesai'} />
    </section>
    {user.role === 'sopir_bentor' ? <section className="panel driver-home-card"><span className="stat-icon stat-blue"><Truck size={19} /></span><div><h2>Periksa tugas pengangkutan Anda</h2><p>{assignments.filter((assignment) => ['Menunggu Sopir', 'Terlambat'].includes(assignment.status_tugas) || (assignment.sopir?.id_pengguna === user.id && !['Terverifikasi', 'Menunggu Verifikasi'].includes(assignment.status_tugas))).length} tugas tersedia atau aktif.</p></div><button className="primary-button" onClick={() => onNavigate('Penugasan')}>Buka tugas <ArrowRight size={15} /></button></section> : <>
      <div className="home-section-heading"><div><h2>Aktivitas terbaru</h2><p>Laporan sampah yang tercatat di area kampus.</p></div>{user.role === 'petugas_gedung' && <button className="primary-button" onClick={onCreateReport}><Plus size={16} /> Buat laporan</button>}</div>
      <ReportsTable reports={reports.slice(0, 5)} onOpenAttachment={onOpenAttachment} />
      <div className="dashboard-shortcuts"><button onClick={() => onNavigate('Laporan sampah')}><FileText size={17} /><span><strong>Kelola laporan</strong><small>Telusuri status penjemputan sampah.</small></span><ArrowRight size={16} /></button><button onClick={() => onNavigate('Peta kampus')}><MapPin size={17} /><span><strong>Peta kampus</strong><small>Lihat lokasi TPS dan laporan gedung.</small></span><ArrowRight size={16} /></button>{user.role === 'admin' && <button onClick={() => onNavigate('Penugasan')}><Truck size={17} /><span><strong>Penugasan bentor</strong><small>{stats.activeTasks} perjalanan sedang aktif.</small></span><ArrowRight size={16} /></button>}</div>
    </>}
  </>
}

function StatCard({ icon: Icon, label, value, color, caption }: { icon: LucideIcon; label: string; value: number; color: string; caption: string }) {
  return <article className="stat-card"><div className="stat-top"><span className={`stat-icon stat-${color}`}><Icon size={18} /></span><MoreHorizontal size={18} color="#a1aaa4" /></div><span className="stat-label">{label}</span><div className="stat-value-line"><strong>{String(value).padStart(2, '0')}</strong></div><small className="stat-caption">{caption}</small></article>
}

function ReportsPage({ user, reports, search, statusFilter, onSearch, onStatusFilter, onRefresh, onOpenAttachment, onCreate }: { user: User; reports: Report[]; search: string; statusFilter: string; onSearch: (value: string) => void; onStatusFilter: (value: string) => void; onRefresh: () => void; onOpenAttachment: (preview: AttachmentPreview) => void; onCreate: () => void }) {
  return <section className="panel page-table-panel"><div className="table-toolbar"><div><h2>Semua laporan</h2><p>{user.role === 'petugas_gedung' ? 'Laporan yang Anda catat dari area gedung.' : 'Laporan kondisi sampah dari seluruh area kampus.'}</p></div><div className="table-controls"><label className="search-control"><Search size={16} /><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Cari laporan atau lokasi..." /></label><select className="filter-control" value={statusFilter} onChange={(event) => onStatusFilter(event.target.value)}><option>Semua status</option><option>Menunggu Akumulasi</option><option>Masuk Penugasan</option><option>Dijemput</option><option>Selesai</option></select>{user.role === 'petugas_gedung' && <button className="primary-button table-create" onClick={onCreate}><Plus size={16} /> Laporan</button>}</div></div>
    <ReportsTable reports={reports} onOpenAttachment={onOpenAttachment} />
    <div className="table-pagination"><span>Menampilkan <strong>{reports.length}</strong> laporan</span><button className="pagination-refresh" onClick={onRefresh}><RefreshCw size={15} aria-hidden="true" />Muat ulang data</button></div>
  </section>
}

function ReportsTable({ reports, onOpenAttachment }: { reports: Report[]; onOpenAttachment: (preview: AttachmentPreview) => void }) {
  return <div className="panel reports-panel"><div className="table-scroll"><table><thead><tr><th>LOKASI & ID</th><th>KONDISI</th><th>KANTONG</th><th>PELAPOR</th><th>BUKTI</th><th>STATUS</th></tr></thead><tbody>
    {reports.map((report) => <tr key={report.id}><td><strong>{report.building}</strong><small>{report.id} · {report.time}</small></td><td><ConditionBadge condition={report.condition} /></td><td>{report.bags} kantong</td><td>{report.reporter}</td><td>{report.attachment ? <button type="button" className="file-link" onClick={() => onOpenAttachment({ url: report.attachment as string, title: `Bukti laporan · ${report.building}` })}><FileText size={14} />Buka bukti</button> : <span className="field-help">Tidak ada foto</span>}</td><td><StatusBadge status={report.status} /></td></tr>)}
  </tbody></table>{reports.length === 0 && <div className="empty-state"><Search size={22} /><strong>Belum ada laporan</strong><span>Laporan baru dari petugas akan muncul di sini.</span></div>}</div></div>
}

function AssignmentsPage({
  user,
  assignments,
  buildings,
  officialDisposal,
  disposalLocations,
  driverPosition,
  focusedAssignmentId,
  onSelectAssignment,
  onError,
  onClaim,
  onStart,
  onCollect,
  onProof,
  onOpenAttachment,
}: {
  user: User
  assignments: ApiAssignment[]
  buildings: MapBuilding[]
  officialDisposal: OfficialDisposal | null
  disposalLocations: OfficialDisposal[]
  driverPosition: { latitude: number; longitude: number } | null
  focusedAssignmentId: string | null
  onSelectAssignment: (id: string | null) => void
  onError: (message: string) => void
  onClaim: (id: string) => void
  onStart: (id: string) => void
  onCollect: (assignmentId: string, detailId: string, building: string) => void
  onProof: (id: string) => void
  onOpenAttachment: (preview: AttachmentPreview) => void
}) {
  const [now, setNow] = useState(0)
  const [routeOrders, setRouteOrders] = useState<Record<string, string[]>>({})
  const focusedMapRef = useRef<HTMLDivElement>(null)
  const focusedMapScrolled = useRef('')
  const optimizedRouteKey = useRef('')
  useEffect(() => {
    const timerId = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timerId)
  }, [])
  useEffect(() => {
    if (!focusedAssignmentId || !driverPosition) return
    const assignment = assignments.find((item) => item.id_penugasan === focusedAssignmentId
      && item.sopir?.id_pengguna === user.id)
    if (!assignment) return
    const targetDisposal = resolveAssignmentDisposal(assignment, disposalLocations, officialDisposal)
    const pendingStops = assignment.detail_penugasan.filter((detail) => !detail.log_penjemputan)
    const stopsByBuilding = new globalThis.Map<string, typeof pendingStops>()
    pendingStops.forEach((detail) => {
      const buildingStops = stopsByBuilding.get(detail.laporan.gedung.id_gedung) || []
      buildingStops.push(detail)
      stopsByBuilding.set(detail.laporan.gedung.id_gedung, buildingStops)
    })
    const routeStops = [...stopsByBuilding.values()]
    if (routeStops.length < 2) return
    const routeKey = [
      focusedAssignmentId,
      routeStops.map((details) => details.map((detail) => detail.id_detail).join('+')).join(','),
      driverPosition.latitude.toFixed(5),
      driverPosition.longitude.toFixed(5),
      targetDisposal ? `${targetDisposal.latitude},${targetDisposal.longitude}` : '',
    ].join(':')
    if (optimizedRouteKey.current === routeKey) return
    optimizedRouteKey.current = routeKey

    const coordinates = [
      `${driverPosition.longitude},${driverPosition.latitude}`,
      ...routeStops.map(([detail]) => `${detail.laporan.gedung.koordinat_long},${detail.laporan.gedung.koordinat_lat}`),
      ...(targetDisposal ? [`${targetDisposal.longitude},${targetDisposal.latitude}`] : []),
    ]
    const parameters = new URLSearchParams({ source: 'first', roundtrip: 'false', overview: 'false' })
    if (targetDisposal) parameters.set('destination', 'last')
    fetch(`https://router.project-osrm.org/trip/v1/driving/${coordinates.join(';')}?${parameters}`, {
      signal: AbortSignal.timeout(10000),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Layanan rute merespons HTTP ${response.status}.`)
        return response.json() as Promise<{ code: string; waypoints?: { waypoint_index: number }[]; message?: string }>
      })
      .then((payload) => {
        const stopWaypoints = routeStops.map((details, index) => ({
          detailIds: details.map((detail) => detail.id_detail),
          waypointIndex: payload.waypoints?.[index + 1]?.waypoint_index,
        }))
        const indices = stopWaypoints.map((stop) => stop.waypointIndex)
        if (payload.code !== 'Ok' || indices.some((index) => !Number.isInteger(index) || index! < 1 || index! > routeStops.length)) {
          throw new Error(payload.message || 'Urutan rute jalan tidak tersedia.')
        }
        setRouteOrders((current) => ({
          ...current,
          [focusedAssignmentId]: [
            ...assignment.detail_penugasan.filter((detail) => detail.log_penjemputan).map((detail) => detail.id_detail),
            ...stopWaypoints
              .sort((first, second) => first.waypointIndex! - second.waypointIndex!)
              .flatMap((stop) => stop.detailIds),
          ],
        }))
      })
      .catch((cause: Error) => onError(`Urutan rute dari posisi GPS belum dapat dioptimalkan: ${cause.message}`))
  }, [assignments, disposalLocations, driverPosition, focusedAssignmentId, officialDisposal, onError, user.id])
  useEffect(() => {
    const assignment = assignments.find((item) => item.id_penugasan === focusedAssignmentId
      && item.sopir?.id_pengguna === user.id)
    if (!assignment || focusedMapScrolled.current === focusedAssignmentId || !focusedMapRef.current) return
    focusedMapScrolled.current = focusedAssignmentId!
    window.setTimeout(() => focusedMapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 100)
  }, [assignments, focusedAssignmentId, user.id])
  const tasks = user.role === 'sopir_bentor'
    ? assignments.filter((item) => ['Menunggu Sopir', 'Terlambat'].includes(item.status_tugas) || item.sopir?.id_pengguna === user.id)
    : assignments
  const showAssignmentDetail = tasks.some((item) => item.id_penugasan === focusedAssignmentId)
  return <section className="assignment-list">
    <div className="section-intro"><span className="intro-icon"><Truck size={19} /></span><span>{user.role === 'sopir_bentor' ? 'Ambil tugas yang tersedia, kunjungi setiap gedung sesuai urutan, konfirmasi pengambilan, lalu bawa muatan ke lokasi pembuangan tujuan.' : 'Penugasan dibuat otomatis dari laporan yang terkumpul dan ditampilkan untuk pemantauan serta verifikasi.'}</span></div>
    {user.role === 'sopir_bentor' && disposalLocations.length === 0 && <div className="error-banner" role="status"><CircleHelp size={17} /><span>Belum ada lokasi pembuangan aktif. Hubungi administrator sebelum menjalankan penugasan.</span></div>}
    {!showAssignmentDetail && <div className="assignment-summary-list">{tasks.map((assignment) => {
      const destination = assignment.detail_penugasan.map((detail) => detail.laporan.gedung.nama_gedung).join(' · ')
      const schedule = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(assignment.tanggal_penugasan))
      const statusColor = assignment.status_tugas === 'Terverifikasi' || assignment.status_tugas === 'Menunggu Verifikasi'
        ? 'green'
        : ['Dalam Perjalanan', 'Penjemputan', 'Menuju Pembuangan'].includes(assignment.status_tugas)
          ? 'blue'
          : 'amber'
      return <button type="button" className="panel assignment-summary-card" key={assignment.id_penugasan} onClick={() => onSelectAssignment(assignment.id_penugasan)}>
        <span className="assignment-summary-main"><span className="assignment-id">{assignment.id_penugasan}</span><strong>{destination ? `${destination} → ${assignment.nama_lokasi_tpa_target}` : assignment.nama_lokasi_tpa_target}</strong><span>{schedule} · {assignment.total_rencana_kantong} kantong · {assignment.bentor.plat_nomor}</span></span>
        <span className={`assignment-status assignment-${statusColor}`}><i />{assignment.status_tugas === 'Terlambat' ? 'Terlambat · Tersedia kembali' : assignment.status_tugas}</span>
        <ChevronRight size={18} />
      </button>
    })}</div>}
    {showAssignmentDetail && tasks.filter((item) => item.id_penugasan === focusedAssignmentId).map((assignment) => {
      const targetDisposal = resolveAssignmentDisposal(assignment, disposalLocations, officialDisposal)
      const completedStops = assignment.detail_penugasan.filter((detail) => detail.log_penjemputan).length
      const hasStarted = ['Terlambat', 'Dalam Perjalanan', 'Penjemputan', 'Menuju Pembuangan', 'Menunggu Verifikasi', 'Terverifikasi'].includes(assignment.status_tugas)
      const complete = ['Menunggu Verifikasi', 'Terverifikasi'].includes(assignment.status_tugas)
      const progress = complete ? 100 : assignment.status_tugas === 'Menuju Pembuangan' || (assignment.status_tugas === 'Terlambat' && completedStops === assignment.detail_penugasan.length) ? 85 : hasStarted ? Math.max(25, Math.round(completedStops / assignment.detail_penugasan.length * 75)) : assignment.status_tugas === 'Diambil Sopir' ? 15 : 5
      const deadlineAt = assignment.batas_waktu ? new Date(assignment.batas_waktu).getTime() : null
      const remainingTime = deadlineAt === null ? null : Math.max(0, deadlineAt - now)
      const isBeingWorkedOn = ['Diambil Sopir', 'Dalam Perjalanan', 'Penjemputan', 'Menuju Pembuangan'].includes(assignment.status_tugas)
      const countdown = remainingTime === null ? '' : `${Math.floor(remainingTime / 3600000)}j ${String(Math.floor(remainingTime / 60000) % 60).padStart(2, '0')}m ${String(Math.floor(remainingTime / 1000) % 60).padStart(2, '0')}d`
      const assignmentDriverPosition = user.role === 'sopir_bentor' && assignment.sopir?.id_pengguna === user.id
        ? driverPosition
        : assignment.koordinat_lat_sopir !== null && assignment.koordinat_long_sopir !== null
          ? { latitude: assignment.koordinat_lat_sopir, longitude: assignment.koordinat_long_sopir }
          : null
      const orderedDetails = routeOrders[assignment.id_penugasan]
        ? routeOrders[assignment.id_penugasan]
          .map((detailId) => assignment.detail_penugasan.find((detail) => detail.id_detail === detailId))
          .filter((detail): detail is ApiAssignment['detail_penugasan'][number] => Boolean(detail))
        : assignment.detail_penugasan
      const routeStops = orderedDetails.map((detail) => detail.laporan.gedung)
      const statusColor = assignment.status_tugas === 'Terverifikasi'
        ? 'green'
        : ['Dalam Perjalanan', 'Penjemputan', 'Menuju Pembuangan'].includes(assignment.status_tugas)
          ? 'blue'
          : assignment.status_tugas === 'Menunggu Verifikasi'
            ? 'green'
            : 'amber'
      return <div className="assignment-detail-view" key={assignment.id_penugasan}>
        <button type="button" className="assignment-back-button" onClick={() => onSelectAssignment(null)}><ArrowLeft size={15} /> Semua penugasan</button>
        <article className="panel assignment-card">
        <div className="assignment-top"><span className="assignment-id">{assignment.id_penugasan}</span><div className="assignment-top-status">
          {isBeingWorkedOn && countdown && now > 0 && <span className={`assignment-countdown ${remainingTime !== null && remainingTime <= 15 * 60 * 1000 ? 'assignment-countdown-urgent' : ''}`}><Clock3 size={13} />{remainingTime === 0 ? 'Memproses pelepasan' : `Sisa ${countdown}`}</span>}
          <span className={`assignment-status assignment-${statusColor}`}><i />{assignment.status_tugas === 'Terlambat' ? 'Terlambat · Tersedia kembali' : assignment.status_tugas}</span>
        </div></div>
        <h2>{routeStops.map((building) => building.nama_gedung).join(' · ')}</h2>
        <div className="assignment-meta"><span><Users size={15} /> {assignment.sopir?.nama_lengkap || 'Menunggu sopir'}</span><span><Bike size={15} /> {assignment.bentor.plat_nomor}</span><span><PackageCheck size={15} /> {assignment.total_rencana_kantong} / {assignment.bentor.kapasitas_maks_kantong} kantong</span></div>
        <div className="assignment-progress"><div><span>{assignment.detail_penugasan.length} titik pengangkutan</span><strong>{completedStops} / {assignment.detail_penugasan.length} selesai</strong></div><i><b className={`progress-${statusColor}`} style={{ width: `${progress}%` }} /></i></div>
        <div className="assignment-route-map" ref={assignment.id_penugasan === focusedAssignmentId ? focusedMapRef : undefined}>
          <div className="assignment-route-heading"><strong>Rute penjemputan</strong><span>Urutan jalan dioptimalkan menuju {targetDisposal?.name || 'tujuan berikutnya'}</span></div>
          <MapPanel key={`${assignment.id_penugasan}:${assignment.id_penugasan === focusedAssignmentId ? 'focused' : ''}`} buildings={buildings} route={routeStops} officialDisposal={targetDisposal} driverPosition={assignmentDriverPosition} compact />
        </div>
        <div className="assignment-stops">{orderedDetails.map((detail, index) => <div className={`assignment-stop ${detail.log_penjemputan ? 'assignment-stop-complete' : ''}`} key={detail.id_detail}>
          <span className="assignment-stop-number">{String(index + 1).padStart(2, '0')}</span>
          <div className="assignment-stop-heading"><strong>{detail.laporan.gedung.nama_gedung}</strong><span className={`assignment-stop-status ${detail.log_penjemputan ? 'assignment-stop-status-complete' : ''}`}>{detail.log_penjemputan ? 'Selesai' : detail.status_singgah}</span></div>
          <small>{detail.log_penjemputan ? `${detail.log_penjemputan.jumlah_kantong_aktual} kantong · Dijemput` : `${detail.laporan.jumlah_kantong} kantong · Menunggu`}</small>
          {detail.log_penjemputan && <button type="button" className="file-link assignment-stop-action" onClick={() => onOpenAttachment({ url: detail.log_penjemputan!.url_foto_jemput, title: `Bukti pengambilan · ${detail.laporan.gedung.nama_gedung}` })}><FileText size={14} />Bukti foto<ChevronRight size={14} /></button>}
          {user.role === 'sopir_bentor' && assignment.sopir?.id_pengguna === user.id && !detail.log_penjemputan && ['Dalam Perjalanan', 'Penjemputan'].includes(assignment.status_tugas) && <button type="button" className="secondary-button assignment-stop-action" onClick={() => onCollect(assignment.id_penugasan, detail.id_detail, detail.laporan.gedung.nama_gedung)}>Konfirmasi pengambilan</button>}
        </div>)}</div>
        {assignment.status_tugas === 'Menunggu Verifikasi' && assignment.log_pembuangan_akhir && <div className="assignment-bottom"><span>Bukti pembuangan menunggu verifikasi admin.</span><button type="button" className="file-link" onClick={() => onOpenAttachment({ url: assignment.log_pembuangan_akhir!.url_foto_bukti_tpa, title: 'Bukti pembuangan resmi' })}><FileText size={14} />Bukti pembuangan</button></div>}
        {assignment.log_pembuangan_akhir?.status_verifikasi === 'Ditolak' && <div className="error-banner" role="status"><CircleHelp size={17} /><span>Bukti ditolak: {assignment.log_pembuangan_akhir.catatan_verifikasi || 'silakan perbarui bukti pembuangan.'} Ambil foto bukti baru dan kirim ulang.</span></div>}
        {user.role === 'sopir_bentor' && <div className="assignment-bottom">
          {['Menunggu Sopir', 'Terlambat'].includes(assignment.status_tugas) && <button className="primary-button" onClick={() => onClaim(assignment.id_penugasan)}><Check size={15} /> {assignment.status_tugas === 'Terlambat' ? 'Ambil kembali' : 'Ambil Penugasan'}</button>}
          {assignment.sopir?.id_pengguna === user.id && assignment.status_tugas === 'Diambil Sopir' && <button className="primary-button" onClick={() => onStart(assignment.id_penugasan)}><Truck size={15} /> Jalankan Penugasan</button>}
          {assignment.sopir?.id_pengguna === user.id && assignment.status_tugas === 'Menuju Pembuangan' && <button className="primary-button" onClick={() => onProof(assignment.id_penugasan)} disabled={!targetDisposal}><FileCheck2 size={15} /> {assignment.log_pembuangan_akhir?.status_verifikasi === 'Ditolak' ? 'Kirim ulang bukti' : 'Selesaikan Penugasan'}</button>}
        </div>}
        </article>
      </div>
    })}
    {tasks.length === 0 && <div className="panel empty-state"><Truck size={22} /><strong>{user.role === 'sopir_bentor' ? 'Belum ada tugas tersedia' : 'Belum ada penugasan'}</strong><span>{user.role === 'admin' ? 'Penugasan akan muncul otomatis setelah laporan mencapai ambang akumulasi dan armada tersedia.' : 'Tugas pengangkutan baru akan muncul setelah sampah terakumulasi.'}</span></div>}
  </section>
}

function FleetPage({ vehicles, users, onSave, onDelete }: {
  vehicles: Vehicle[]
  users: ManagedUser[]
  onSave: (id: string | null, details: VehicleInput) => Promise<void>
  onDelete: (id: string) => void
}) {
  const [editor, setEditor] = useState<Vehicle | null | undefined>(undefined)
  return <section className="fleet-admin">
    <div className="table-toolbar fleet-toolbar"><div><h2>Armada terdaftar</h2><p>{vehicles.length} kendaraan tercatat dalam SIPS.</p></div><button className="primary-button" onClick={() => setEditor(null)}><Plus size={16} /> Tambah armada</button></div>
    <div className="fleet-grid">{vehicles.map((vehicle) => {
      const active = vehicle.penugasan.length > 0
      const deleted = vehicle.status_operasional === 'dihapus'
      const status = vehicle.status_operasional === 'tersedia' ? 'Tersedia' : vehicle.status_operasional === 'beroperasi' ? 'Beroperasi' : deleted ? 'Dihapus' : 'Perbaikan'
      return <article className="panel fleet-card" key={vehicle.id_bentor}>
        <div className="fleet-card-head">
          <span className={`fleet-illustration fleet-${vehicle.status_operasional === 'tersedia' ? 'green' : 'blue'}`}><Bike size={28} /></span>
          <span className={`assignment-status assignment-${vehicle.status_operasional === 'tersedia' ? 'green' : 'blue'}`}><i />{status}</span>
        </div>
        <div className="fleet-id">{vehicle.id_bentor}</div><h2>{vehicle.plat_nomor}</h2>
        <div className="fleet-spec"><span>Kapasitas maksimal</span><strong>{vehicle.kapasitas_maks_kantong} kantong</strong></div>
        <div className="fleet-spec"><span>Pemilik armada</span><strong>{vehicle.pemilik?.nama_lengkap || 'Belum ditetapkan'}</strong></div>
        <div className="fleet-actions">
          <button type="button" className="secondary-button" onClick={() => setEditor(vehicle)} disabled={active}>Ubah</button>
          {!deleted && <button type="button" className="danger-button" onClick={() => onDelete(vehicle.id_bentor)} disabled={active}>Hapus</button>}
        </div>
        {active && <small className="field-help">Tidak dapat diubah saat digunakan dalam penugasan.</small>}
      </article>
    })}{vehicles.length === 0 && <div className="panel empty-state"><Bike size={22} /><strong>Belum ada data armada</strong><span>Tambahkan armada untuk mulai mengelola kendaraan.</span></div>}</div>
    {editor !== undefined && <FleetForm vehicle={editor || undefined} users={users} onSave={onSave} onClose={() => setEditor(undefined)} />}
  </section>
}

function FleetForm({ vehicle, users, onSave, onClose }: {
  vehicle?: Vehicle
  users: ManagedUser[]
  onSave: (id: string | null, details: VehicleInput) => Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await onSave(vehicle?.id_bentor || null, {
        id_pemilik: String(form.get('id_pemilik') || '') || null,
        plat_nomor: String(form.get('plat_nomor') || '').toUpperCase(),
        kapasitas_maks_kantong: Number(form.get('kapasitas_maks_kantong')),
        status_operasional: String(form.get('status_operasional') || 'tersedia') as VehicleInput['status_operasional'],
      })
      onClose()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return <ModalShell title={vehicle ? 'Ubah data armada' : 'Tambah armada'} description="Atur nomor plat, kapasitas, status, dan pemilik armada." icon={Bike} onClose={onClose} closeOnEscape={!busy}>
    <form className="admin-form" onSubmit={(event) => void submit(event)}>
      {error && <div className="login-error" role="alert">{error}</div>}
      <label>Nomor plat<input name="plat_nomor" defaultValue={vehicle?.plat_nomor} required minLength={3} maxLength={20} /></label>
      <label>Kapasitas maksimal (kantong)<input name="kapasitas_maks_kantong" type="number" defaultValue={vehicle?.kapasitas_maks_kantong || 10} min={1} max={20} required /></label>
      <label>Pemilik<select name="id_pemilik" defaultValue={vehicle?.id_pemilik || ''}><option value="">Belum ditetapkan</option>{users.map((user) => <option key={user.id} value={user.id}>{user.name} (@{user.username})</option>)}</select></label>
      <label>Status<select name="status_operasional" defaultValue={vehicle?.status_operasional === 'perbaikan' ? 'perbaikan' : 'tersedia'}><option value="tersedia">Tersedia</option><option value="perbaikan">Perbaikan</option></select></label>
      <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Batal</button><button type="submit" className="primary-button" disabled={busy}>{busy ? 'Menyimpan...' : vehicle ? 'Simpan perubahan' : 'Tambah armada'}</button></div>
    </form>
  </ModalShell>
}

function MapPage({ buildings, disposalLocations }: { buildings: MapBuilding[]; disposalLocations: OfficialDisposal[] }) {
  if (buildings.length === 0) return <div className="panel empty-state"><Map size={22} /><strong>Data lokasi belum tersedia</strong><span>Jalankan inisialisasi basis data untuk memuat lokasi kampus.</span></div>
  return <><div className="map-summary"><div><span className="stat-icon stat-green"><MapPin size={17} /></span><span><strong>{buildings.length} titik gedung</strong><small>Koordinat TPS Universitas Andalas</small></span></div><div><i className="map-status-dot" /> {disposalLocations.length} lokasi pembuangan aktif terpetakan</div></div><MapPanel buildings={buildings} disposalLocations={disposalLocations} /><p className="map-data-note">Peta satelit disediakan oleh Esri; peta jalan menggunakan OpenStreetMap. Gunakan pemilih layer di pojok kanan atas untuk berganti tampilan. Titik gedung dan lokasi pembuangan aktif ditampilkan dari basis data SIPS.</p></>
}

function HistoryPage({ user, disposals, reports, onVerify, onReject, onOpenAttachment }: {
  user: User
  disposals: Disposal[]
  reports: Report[]
  onVerify: (id: string) => void
  onReject: (id: string, note: string) => Promise<void>
  onOpenAttachment: (preview: AttachmentPreview) => void
}) {
  const [rejectionId, setRejectionId] = useState<string | null>(null)
  return <>
    <section className="history-callout"><span><ShieldCheck size={20} /></span><div><strong>Setiap pembuangan memiliki jejak yang dapat ditelusuri.</strong><p>Dokumentasi foto dan titik GPS membantu memverifikasi lokasi tujuan pembuangan.</p></div></section>
    <section className="panel page-table-panel"><div className="table-toolbar"><div><h2>Bukti pembuangan akhir</h2><p>Foto, koordinat, jumlah kantong, dan status verifikasi.</p></div></div>
      <div className="history-timeline">{disposals.map((disposal) => <article className="history-entry" key={disposal.id_log_buang}>
        <span className="timeline-mark"><Check size={15} /></span>
        <span className="history-entry-copy">
          <strong>{disposal.nama_lokasi_tpa}</strong>
          <small>{disposal.penugasan.id_penugasan} · {disposal.jumlah_kantong_dibuang} kantong · GPS {disposal.koordinat_lat_tpa.toFixed(5)}, {disposal.koordinat_long_tpa.toFixed(5)}</small>
          {disposal.catatan_verifikasi && <small>Catatan admin: {disposal.catatan_verifikasi}</small>}
        </span>
        <button type="button" className="file-link" onClick={() => onOpenAttachment({ url: disposal.url_foto_bukti_tpa, title: `Bukti pembuangan · ${disposal.nama_lokasi_tpa}` })}><FileText size={14} />Foto</button>
        <StatusBadge status={disposal.status_verifikasi === 'Terverifikasi' ? 'Selesai' : disposal.status_verifikasi === 'Ditolak' ? 'Ditolak' : 'Menunggu Verifikasi'} />
        {user.role === 'admin' && disposal.status_verifikasi === 'Menunggu Verifikasi' && <>
          <button className="table-action-button" onClick={() => onVerify(disposal.id_log_buang)}>Verifikasi</button>
          <button className="table-action-button table-action-danger" onClick={() => setRejectionId(disposal.id_log_buang)}>Tolak</button>
        </>}
      </article>)}
        {disposals.length === 0 && <div className="empty-state"><ShieldCheck size={22} /><strong>Belum ada bukti pembuangan</strong><span>Bukti foto dari sopir akan muncul setelah tugas diselesaikan.</span></div>}</div>
    </section>
    {reports.length > 0 && <><div className="home-section-heading"><div><h2>Laporan selesai</h2><p>Lokasi penjemputan yang sudah ditangani.</p></div></div><ReportsTable reports={reports} onOpenAttachment={onOpenAttachment} /></>}
    {rejectionId && <DisposalRejectionForm
      onClose={() => setRejectionId(null)}
      onSubmit={async (note) => {
        await onReject(rejectionId, note)
        setRejectionId(null)
      }}
    />}
  </>
}

function DisposalRejectionForm({ onClose, onSubmit }: { onClose: () => void; onSubmit: (note: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await onSubmit(String(new FormData(event.currentTarget).get('note') || '').trim())
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return <ModalShell title="Tolak bukti pembuangan" description="Tuliskan alasan agar sopir tahu bukti atau data yang perlu diperbaiki." icon={CircleHelp} onClose={onClose} closeOnEscape={!busy}>
    <form className="admin-form" onSubmit={(event) => void submit(event)}>
      {error && <div className="login-error" role="alert">{error}</div>}
      <label>Alasan penolakan<textarea name="note" rows={4} minLength={3} maxLength={1000} required placeholder="Contoh: Foto tidak menunjukkan lokasi pembuangan." /></label>
      <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Batal</button><button type="submit" className="primary-button confirmation-danger" disabled={busy}>{busy ? 'Menyimpan...' : 'Tolak bukti'}</button></div>
    </form>
  </ModalShell>
}

function ReportModal({ buildings, photo, onPhotoChange, error, onClose, onSubmit, closeOnEscape }: { buildings: Building[]; photo: File | null; onPhotoChange: (photo: File | null) => void; error: string; onClose: () => void; onSubmit: (form: FormData) => void; closeOnEscape: boolean }) {
  return <ModalShell title="Buat laporan sampah" description="Catat jumlah dan kondisi sampah untuk dimasukkan ke akumulasi penjemputan." icon={FilePlus2} onClose={onClose} closeOnEscape={closeOnEscape}><form onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)) }}>
    {error && <div className="login-error" role="alert">{error}</div>}
    <label>Lokasi gedung<select name="id_gedung" required defaultValue=""><option value="" disabled>Pilih gedung</option>{buildings.map((building) => <option key={building.id_gedung} value={building.id_gedung}>{building.nama_gedung}</option>)}</select></label>
    <div className="form-row"><label>Jumlah kantong<input name="jumlah_kantong" type="number" min="1" max="20" placeholder="Contoh: 12" required /></label><label>Kondisi sampah<select name="kondisi_sampah" defaultValue="Hampir Penuh"><option>Normal</option><option>Hampir Penuh</option><option>Penuh</option><option>Mendesak</option></select></label></div>
    <label>Catatan<textarea name="catatan" placeholder="Catatan untuk sopir atau pengelola (opsional)" rows={3} /></label>
    <CameraCapture label="Foto kondisi sampah (wajib)" photo={photo} onPhotoChange={onPhotoChange} />
    <small className="field-help">Lampirkan foto kondisi sampah sebagai dokumentasi. Format JPG, PNG, atau WebP, maksimal 4 MB.</small>
    <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Batal</button><button type="submit" className="primary-button" disabled={!photo}><FileCheck2 size={16} /> Kirim ke akumulasi</button></div>
  </form></ModalShell>
}

function CollectionModal({ building, photo, onPhotoChange, error, onClose, onSubmit, closeOnEscape }: { building: string; photo: File | null; onPhotoChange: (photo: File | null) => void; error: string; onClose: () => void; onSubmit: (form: FormData) => void; closeOnEscape: boolean }) {
  return <ModalShell title="Konfirmasi pengambilan" description={`Catat jumlah aktual dan bukti foto dari ${building}.`} icon={PackageCheck} onClose={onClose} closeOnEscape={closeOnEscape}><form onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)) }}>
    {error && <div className="login-error" role="alert">{error}</div>}
    <label>Jumlah kantong yang benar-benar diambil<input name="jumlah_kantong_aktual" type="number" min="0" max="10000" placeholder="Jumlah aktual" required /></label>
    <CameraCapture label="Foto bukti pengambilan" photo={photo} onPhotoChange={onPhotoChange} />
    <small className="field-help">Foto bukti pengambilan wajib dilampirkan. Format JPG, PNG, atau WebP, maksimal 4 MB.</small>
    <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Batal</button><button type="submit" className="primary-button" disabled={!photo}><Check size={16} /> Konfirmasi Pengambilan</button></div>
  </form></ModalShell>
}

function ProofModal({ photo, officialDisposal, onPhotoChange, error, onClose, onSubmit, closeOnEscape }: { photo: File | null; officialDisposal: OfficialDisposal | null; onPhotoChange: (photo: File | null) => void; error: string; onClose: () => void; onSubmit: (form: FormData) => void; closeOnEscape: boolean }) {
  return <ModalShell title="Selesaikan penugasan" description={`Kirim bukti di ${officialDisposal?.name || 'lokasi pembuangan tujuan'}. GPS harus berada di dalam radius lokasi tersebut.`} icon={FileCheck2} onClose={onClose} closeOnEscape={closeOnEscape}><form onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)) }}>
    {error && <div className="login-error" role="alert">{error}</div>}
    <label>Jumlah kantong yang dibuang<input name="jumlah_kantong" type="number" min="0" max="10000" placeholder="Jumlah aktual" required /></label>
    <label>Lokasi resmi<input value={officialDisposal?.name || 'PPST UNAND'} readOnly /></label>
    <CameraCapture label="Foto bukti di lokasi pembuangan" photo={photo} onPhotoChange={onPhotoChange} />
    <small className="field-help">Foto diambil langsung dengan kamera dalam format JPG, PNG, atau WebP, maksimal 4 MB. Koordinat GPS direkam saat dikirim.</small>
    <div className="gps-notice"><MapPin size={16} /><span>{officialDisposal ? `GPS harus berada dalam radius ${officialDisposal.radiusMeters} m dari ${officialDisposal.name}. Izinkan akses lokasi saat mengirim.` : 'Koordinat PPST UNAND belum dikonfigurasi; penyelesaian penugasan dikunci.'}</span></div>
    <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Batal</button><button type="submit" className="primary-button" disabled={!photo || !officialDisposal}><ShieldCheck size={16} /> Selesaikan Penugasan</button></div>
  </form></ModalShell>
}

function CameraCapture({ label, photo, onPhotoChange }: { label: string; photo: File | null; onPhotoChange: (photo: File | null) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const requestIdRef = useRef(0)
  const [cameraError, setCameraError] = useState('')
  const [cameraLoading, setCameraLoading] = useState(true)
  const [previewUrl, setPreviewUrl] = useState('')

  const stopCamera = useCallback(() => {
    requestIdRef.current += 1
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
  }, [])

  const startCamera = useCallback(async () => {
    const requestId = ++requestIdRef.current
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Kamera tidak tersedia. Buka aplikasi melalui localhost atau HTTPS.')
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      if (requestId !== requestIdRef.current) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }
      setCameraLoading(false)
    } catch (cause) {
      if (requestId !== requestIdRef.current) return
      stopCamera()
      setCameraLoading(false)
      const errorName = cause instanceof DOMException ? cause.name : ''
      const message = errorName === 'NotAllowedError'
        ? 'Izin kamera ditolak. Izinkan akses kamera di pengaturan peramban, lalu coba lagi.'
        : errorName === 'NotFoundError'
          ? 'Kamera tidak ditemukan pada perangkat ini.'
          : errorName === 'NotReadableError'
            ? 'Kamera sedang digunakan aplikasi lain. Tutup aplikasi tersebut lalu coba lagi.'
            : cause instanceof Error
              ? cause.message
              : 'Kamera gagal dibuka. Periksa izin kamera lalu coba lagi.'
      setCameraError(message)
    }
  }, [stopCamera])

  useEffect(() => {
    const startupTimer = window.setTimeout(() => { void startCamera() }, 0)
    return () => {
      window.clearTimeout(startupTimer)
      stopCamera()
    }
  }, [startCamera, stopCamera])

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  function capturePhoto() {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || !video.videoWidth || !video.videoHeight) {
      setCameraError('Kamera belum siap. Tunggu sebentar lalu coba lagi.')
      return
    }
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight))
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    const context = canvas.getContext('2d')
    if (!context) {
      setCameraError('Foto tidak dapat diproses oleh peramban ini.')
      return
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    const requestId = requestIdRef.current
    canvas.toBlob((blob) => {
      if (requestId !== requestIdRef.current) return
      if (!blob) {
        setCameraError('Foto gagal diambil. Coba gunakan kamera lagi.')
        return
      }
      const capturedPhoto = new File([blob], `bukti-${Date.now()}.jpg`, { type: 'image/jpeg' })
      setPreviewUrl(URL.createObjectURL(capturedPhoto))
      onPhotoChange(capturedPhoto)
      setCameraError('')
      stopCamera()
    }, 'image/jpeg', 0.8)
  }

  function retakePhoto() {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    setPreviewUrl('')
    onPhotoChange(null)
    setCameraLoading(true)
    setCameraError('')
    void startCamera()
  }

  function retryCamera() {
    setCameraLoading(true)
    setCameraError('')
    void startCamera()
  }

  return <div className="camera-capture">
    <strong>{label}</strong>
    <div className="camera-preview">
      {photo && previewUrl
        ? <img src={previewUrl} alt="Pratinjau foto bukti yang diambil" />
        : <video ref={videoRef} autoPlay playsInline muted aria-label="Pratinjau kamera" />}
    </div>
    {cameraError && <p className="camera-error" role="alert">{cameraError}</p>}
    <div className="camera-actions">
      {photo
        ? <button type="button" className="secondary-button" onClick={retakePhoto}><Camera size={15} /> Ambil ulang foto</button>
        : <>
          <button type="button" className="primary-button" onClick={capturePhoto} disabled={cameraLoading || Boolean(cameraError)}><Camera size={15} />{cameraLoading ? 'Membuka kamera...' : 'Ambil foto'}</button>
          {cameraError && <button type="button" className="secondary-button" onClick={retryCamera}>Coba lagi</button>}
        </>}
    </div>
    <canvas ref={canvasRef} className="camera-canvas" />
  </div>
}

function AttachmentPreviewModal({ preview, onClose }: { preview: AttachmentPreview; onClose: () => void }) {
  const isPdf = /\.pdf(?:$|[?#])/i.test(preview.url)
  const [imageFailed, setImageFailed] = useState(false)

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return <div className="attachment-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="attachment-preview-dialog" role="dialog" aria-modal="true" aria-labelledby="attachment-preview-title">
      <header className="attachment-preview-header">
        <div><span className="modal-icon"><FileText size={20} /></span><h2 id="attachment-preview-title">{preview.title}</h2></div>
        <button type="button" className="icon-button" aria-label="Tutup pratinjau" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="attachment-preview-content">
        {isPdf
          ? <iframe title={preview.title} src={apiUrl(preview.url)} />
          : imageFailed
            ? <p className="attachment-preview-error" role="alert">Gambar bukti tidak dapat dimuat. Periksa koneksi server lalu coba lagi.</p>
            : <img src={apiUrl(preview.url)} alt={preview.title} onError={() => setImageFailed(true)} />}
      </div>
      <footer className="attachment-preview-footer">
        <button type="button" className="secondary-button" onClick={onClose}><ArrowLeft size={15} /> Kembali ke halaman sebelumnya</button>
      </footer>
    </section>
  </div>
}

function ConfirmationModal({ confirmation, onCancel, onConfirm }: {
  confirmation: Pick<PendingConfirmation, 'title' | 'description' | 'confirmLabel' | 'dangerous'>
  onCancel: () => void
  onConfirm: () => void
}) {
  return <ModalShell title={confirmation.title} description={confirmation.description} icon={CircleHelp} onClose={onCancel} titleId="confirmation-title">
    <div className="modal-actions">
      <button type="button" className="secondary-button" onClick={onCancel} autoFocus>Batal</button>
      <button type="button" className={`primary-button ${confirmation.dangerous ? 'confirmation-danger' : ''}`} onClick={onConfirm}>{confirmation.confirmLabel}</button>
    </div>
  </ModalShell>
}

function ModalShell({ title, description, icon: Icon, onClose, children, closeOnEscape = true, titleId = 'modal-title' }: {
  title: string
  description: string
  icon: LucideIcon
  onClose: () => void
  children: ReactNode
  closeOnEscape?: boolean
  titleId?: string
}) {
  useEffect(() => {
    if (!closeOnEscape) return
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [closeOnEscape, onClose])

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby={titleId}><div className="modal-header"><div><span className="modal-icon"><Icon size={20} /></span><div><h2 id={titleId}>{title}</h2><p>{description}</p></div></div><button type="button" className="icon-button" aria-label="Tutup modal" onClick={onClose}><X size={18} /></button></div>{children}</section></div>
}

function ConditionBadge({ condition }: { condition: Condition }) {
  const className = condition === 'Mendesak' ? 'condition-urgent' : condition === 'Penuh' ? 'condition-full' : condition === 'Hampir penuh' ? 'condition-near' : 'condition-normal'
  return <span className={`condition-badge ${className}`}><i />{condition}</span>
}

function StatusBadge({ status }: { status: ReportStatus | 'Menunggu Verifikasi' | 'Ditolak' }) {
  const className = status === 'Selesai' ? 'status-done' : status === 'Ditolak' ? 'status-rejected' : ['Menunggu Akumulasi', 'Menunggu Verifikasi'].includes(status) ? 'status-waiting' : 'status-assigned'
  return <span className={`status-badge ${className}`}><i />{status}</span>
}

export default App
