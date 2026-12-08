import { createContext, useContext, useCallback, useEffect, useState } from 'react'
import { HashRouter, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { supabase } from './lib/supabase'
import { getProfile, listWardrobes } from './lib/data'
import { WardrobeContext } from './lib/wardrobeContext'
import Login from './pages/Login'
import Today from './pages/Today'
import Closet from './pages/Closet'
import GarmentEdit from './pages/GarmentEdit'
import GarmentDetail from './pages/GarmentDetail'
import BulkAdd from './pages/BulkAdd'
import Stylist from './pages/Stylist'
import Outfits from './pages/Outfits'
import OutfitBuilder from './pages/OutfitBuilder'
import ToBuy from './pages/ToBuy'
import Profile from './pages/Profile'
import { BagIcon, GridIcon, HangerIcon, PersonIcon, SparkIcon, SunIcon } from './components/Icons'

const AuthContext = createContext(null)
export const useAuth = () => useContext(AuthContext)

const NAV = [
  { to: '/', label: 'Today', icon: SunIcon, end: true },
  { to: '/closet', label: 'Closet', icon: HangerIcon },
  { to: '/stylist', label: 'Stylist', icon: SparkIcon },
  { to: '/outfits', label: 'Outfits', icon: GridIcon },
  { to: '/tobuy', label: 'To Buy', icon: BagIcon },
  { to: '/profile', label: 'Profile', icon: PersonIcon },
]

function Wordmark() {
  return (
    <div className="wordmark">
      Ward<span className="amp">&</span>Robe
    </div>
  )
}

export default function App() {
  const [session, setSession] = useState(undefined)

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      if (data.session) {
        // Verify the stored token against the server — a stale or orphaned
        // session otherwise causes confusing errors deeper in the app.
        const { error } = await supabase.auth.getUser()
        if (error) {
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
          setSession(null)
          return
        }
      }
      setSession(data.session)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  if (session === undefined) return null
  if (!session) return <Login />

  return (
    <AuthContext.Provider value={{ user: session.user }}>
      <HashRouter>
        <WardrobeShell key={session.user.id} userId={session.user.id} />
      </HashRouter>
    </AuthContext.Provider>
  )
}

function WardrobeShell({ userId }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [wardrobes, setWardrobes] = useState(null)
  const [primaryName, setPrimaryName] = useState('My wardrobe')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [selectedId, setSelectedId] = useState(() => readWardrobeSelection(userId))
  const wardrobeId = wardrobes?.some(({ id }) => id === selectedId) ? selectedId : null

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [options, primary] = await Promise.all([
        listWardrobes(),
        getProfile(userId, { createIfMissing: false }).catch(() => null),
      ])
      setWardrobes(options)
      setPrimaryName(primary?.display_name || 'My wardrobe')
    } catch {
      setError('Could not open your wardrobes.')
    } finally {
      setLoading(false)
    }
  }, [userId])

  useEffect(() => { load() }, [load])

  function switchWardrobe(id) {
    saveWardrobeSelection(userId, id)
    setSelectedId(id || null)
    const tab = NAV.find(({ to }) => to === location.pathname)
    navigate(tab?.to || '/closet', { replace: true })
  }

  function profileSaved(profile) {
    const name = profile.display_name || 'My wardrobe'
    if (wardrobeId) {
      setWardrobes((current) => current.map((entry) => entry.id === wardrobeId ? { ...entry, display_name: name } : entry))
    } else {
      setPrimaryName(name)
    }
  }

  return (
    <div className="shell">
      <nav className="tabbar" aria-label="Main">
        <Wordmark />
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
            <Icon />
            {label}
          </NavLink>
        ))}
      </nav>
      <div style={{ flex: 1, minWidth: 0 }}>
        <header className={wardrobes?.length ? 'topbar has-wardrobes' : 'topbar'}>
          <div className="topbar-inner">
            <Wordmark />
            {wardrobes?.length > 0 && (
              <label className="wardrobe-switcher">
                <span className="eyebrow">Wardrobe</span>
                <select value={wardrobeId || ''} onChange={(event) => switchWardrobe(event.target.value)}>
                  <option value="">{primaryName}</option>
                  {wardrobes.map(({ id, display_name }) => <option key={id} value={id}>{display_name}</option>)}
                </select>
              </label>
            )}
          </div>
        </header>
        <main className="shell-main">
          {loading ? (
            <p className="muted" role="status">Opening wardrobes…</p>
          ) : error ? (
            <div className="stack" role="alert">
              <p className="form-msg">{error}</p>
              <div><button className="btn small" onClick={load}>Retry</button></div>
            </div>
          ) : (
            <WardrobeContext.Provider value={{ id: wardrobeId, profileSaved }}>
              <Routes key={wardrobeId || 'primary'}>
                <Route path="/" element={<Today />} />
                <Route path="/closet" element={<Closet />} />
                <Route path="/closet/new" element={<GarmentEdit />} />
                <Route path="/closet/bulk" element={<BulkAdd />} />
                <Route path="/closet/:id" element={<GarmentDetail />} />
                <Route path="/closet/:id/edit" element={<GarmentEdit />} />
                <Route path="/stylist" element={<Stylist />} />
                <Route path="/outfits" element={<Outfits />} />
                <Route path="/outfits/new" element={<OutfitBuilder />} />
                <Route path="/tobuy" element={<ToBuy />} />
                <Route path="/profile" element={<Profile />} />
                <Route path="*" element={<Today />} />
              </Routes>
            </WardrobeContext.Provider>
          )}
        </main>
      </div>
    </div>
  )
}

function readWardrobeSelection(userId) {
  try {
    return window.sessionStorage.getItem(`wardrobe:selection:${userId}`)
  } catch {
    return null
  }
}

function saveWardrobeSelection(userId, id) {
  try {
    window.sessionStorage.setItem(`wardrobe:selection:${userId}`, id)
  } catch {
    // The selection still works while this page is open.
  }
}
