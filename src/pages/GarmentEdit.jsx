import { resolvePhoto } from '../lib/wardrobePhotos'
import WardrobePhoto from '../components/WardrobePhoto'
import { useWardrobeId } from '../lib/wardrobeContext'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../App'
import { analyzePhoto, deleteWishlistItem, getGarment, reconcileFailedGarmentSave, removePhotos, saveGarment, uploadPhoto } from '../lib/data'
import { CATEGORIES, categoryById, COLORS, FORMALITY, LOCATIONS, STATUSES, WARMTH } from '../lib/constants'

const BLANK = {
  name: '', category: 'casual_shirt', brand: '', size: '', color: '', pattern: '',
  material: '', location: 'dc', formality: 'casual', warmth: 'all', status: 'active',
  notes: '', fit_notes: '',
}

export default function GarmentEdit() {
  const wardrobeId = useWardrobeId()
  const { id } = useParams()
  const navigate = useNavigate()
  const { state } = useLocation()
  const { user } = useAuth()
  const [g, setG] = useState(() => {
    if (id) return null
    const prefill = state?.prefill || {}
    const meta = prefill.category ? categoryById(prefill.category) : null
    return { ...BLANK, ...(wardrobeId ? { location: '' } : {}), ...(meta ? { formality: meta.formality, warmth: meta.warmth } : {}), ...prefill }
  })
  const [newPhotos, setNewPhotos] = useState([]) // { file, preview }
  const [removed, setRemoved] = useState([]) // existing gallery URLs marked for removal
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [aiNote, setAiNote] = useState(null)
  const [customColor, setCustomColor] = useState(false)
  // Fields the user (or a prefill) has already set — AI suggestions never overwrite these
  const touched = useRef(new Set(Object.keys(state?.prefill || {})))

  useEffect(() => {
    if (id) getGarment(id, wardrobeId).then(setG).catch((e) => setErr(e.message))
  }, [id, wardrobeId])

  function set(k, v) {
    touched.current.add(k)
    setG((cur) => ({ ...cur, [k]: v }))
  }

  function pickCategory(catId) {
    const meta = categoryById(catId)
    touched.current.add('category').add('formality').add('warmth')
    setG((cur) => ({ ...cur, category: catId, formality: meta.formality, warmth: meta.warmth }))
  }

  function onPhotos(e) {
    const files = Array.from(e.target.files || [])
    if (!files.length) return
    const firstBatch = newPhotos.length === 0
    setNewPhotos((cur) => [
      ...cur,
      ...files.map((file) => ({ file, preview: URL.createObjectURL(file) })),
    ])
    e.target.value = '' // allow picking the same files again later
    if (!id && firstBatch) autoFill(files)
  }

  // Re-run analysis on demand using new photos plus any already-saved ones
  async function reanalyze() {
    const sources = newPhotos.map((p) => p.file)
    const existing = [g.photo_url, ...(g.photos || []).filter((u) => !removed.includes(u))].filter(Boolean)
    for (const url of existing.slice(0, Math.max(0, 3 - sources.length))) {
      try {
        sources.push(await fetch(await resolvePhoto(url)).then((r) => {
          if (!r.ok) throw new Error('Photo unavailable')
          return r.blob()
        }))
      } catch { /* skip photos that fail to load */ }
    }
    if (sources.length) await autoFill(sources)
  }

  // Ask Claude vision to read the photos (garment + any label close-ups)
  // and fill whatever the user hasn't set
  async function autoFill(files) {
    setAnalyzing(true)
    setAiNote(null)
    try {
      const res = await analyzePhoto(files)
      if (res?.error === 'no_key') {
        setAiNote('Tip: add your Anthropic key on the Profile page and photos will fill this form in automatically.')
        return
      }
      if (!res?.fields) return
      setG((cur) => {
        const merged = { ...cur }
        // Text fields: fill only blanks the user hasn't touched
        for (const k of ['name', 'brand', 'size', 'color', 'pattern', 'material']) {
          const blank = !cur[k] || !String(cur[k]).trim()
          if (res.fields[k] && blank && !touched.current.has(k)) merged[k] = res.fields[k]
        }
        // Category / dress code / weight have defaults — only auto-set on new garments
        if (!id) {
          for (const k of ['category', 'formality', 'warmth']) {
            if (res.fields[k] && !touched.current.has(k)) merged[k] = res.fields[k]
          }
        }
        return merged
      })
    } catch (err) {
      // best-effort, but key problems should not fail silently
      try {
        const body = await err.context?.json()
        if (body?.error === 'anthropic_error') {
          setAiNote(/authentication|invalid x-api-key|401/i.test(body.detail || '')
            ? 'Auto-fill couldn’t run: the Anthropic key was rejected — re-paste it on the Profile page.'
            : 'Auto-fill couldn’t reach the AI service just now — fill in by hand or try Re-analyze.')
        }
      } catch { /* leave quiet for network blips */ }
    } finally {
      setAnalyzing(false)
    }
  }

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    const uploaded = []
    const targetId = id || crypto.randomUUID()
    try {
      for (const p of newPhotos) uploaded.push(await uploadPhoto(user.id, p.file, wardrobeId, targetId))
      const pending = [...uploaded]
      let photo_url = g.photo_url || null
      const gallery = (g.photos || []).filter((u) => !removed.includes(u))
      if (!photo_url && pending.length) {
        photo_url = pending.shift()
      }
      gallery.push(...pending)
      const fields = {
        ...(!id ? { id: targetId } : {}),
        name: g.name.trim(), category: g.category, brand: g.brand || null, size: g.size || null,
        color: g.color || null, pattern: g.pattern || null, material: g.material || null,
        location: g.location || null, formality: g.formality, warmth: g.warmth, status: g.status,
        notes: g.notes || null, fit_notes: g.fit_notes || null,
        photo_url, photos: gallery,
      }
      const saved = await saveGarment(fields, id, wardrobeId)
      if (removed.length) await removePhotos(removed).catch(() => {})
      // Arrived here from a purchased shopping-list item — clear it off the list
      if (state?.wishlistId) await deleteWishlistItem(state.wishlistId, wardrobeId).catch(() => {})
      navigate(`/closet/${saved.id}`, { replace: true })
    } catch (e2) {
      const recovered = await reconcileFailedGarmentSave(targetId, uploaded, wardrobeId).catch(() => null)
      if (recovered) {
        navigate(`/closet/${recovered.id}`, { replace: true })
        return
      }
      setErr(e2.message)
      setBusy(false)
    }
  }

  if (!g) return <p className="muted">{err || 'Fetching the garment…'}</p>

  return (
    <div className="stack" style={{ maxWidth: 560 }}>
      <div className="page-head">
        <div>
          <div className="eyebrow">{id ? 'Edit entry' : 'New entry'}</div>
          <h1>{id ? g.name || 'Edit garment' : 'Catalog a garment'}</h1>
        </div>
      </div>

      <form onSubmit={submit} className="card">
        <div className="field">
          <label>Photos</label>
          {(g.photo_url || (g.photos || []).some((u) => !removed.includes(u)) || newPhotos.length > 0) && (
            <div className="photo-thumbs" style={{ marginBottom: 8 }}>
              {g.photo_url && (
                <div className="pt">
                  <WardrobePhoto src={g.photo_url} alt="Cover" />
                  <span className="tag">Cover</span>
                </div>
              )}
              {(g.photos || []).filter((u) => !removed.includes(u)).map((u) => (
                <div className="pt" key={u}>
                  <WardrobePhoto src={u} alt="Garment" />
                  <button type="button" className="x" aria-label="Remove this photo"
                    onClick={() => setRemoved((r) => [...r, u])}>×</button>
                </div>
              ))}
              {newPhotos.map((p, i) => (
                <div className="pt" key={p.preview}>
                  <img src={p.preview} alt="New upload" />
                  {!g.photo_url && i === 0 && <span className="tag">Cover</span>}
                  <button type="button" className="x" aria-label="Remove this photo"
                    onClick={() => setNewPhotos((cur) => cur.filter((x) => x !== p))}>×</button>
                </div>
              ))}
            </div>
          )}
          <div className="row">
            <label className="btn ghost file-label">
              Upload from this device
              <input type="file" accept="image/*" multiple onChange={onPhotos} style={{ display: 'none' }} />
            </label>
            {(g.photo_url || (g.photos || []).length > 0 || newPhotos.length > 0) && (
              <button type="button" className="btn ghost small" onClick={reanalyze} disabled={analyzing}>
                ✨ Re-analyze photos
              </button>
            )}
          </div>
          <span className="muted">
            Pick several at once — the first becomes the cover photo, and a close-up of the
            brand or size tag helps the auto-fill read them. On your phone this opens your photo library (or camera).
          </span>
          {analyzing && <span className="muted">✨ Reading the photos to fill in the details…</span>}
          {aiNote && <span className="muted">{aiNote}</span>}
        </div>

        <div className="field">
          <label htmlFor="gname">Name</label>
          <input id="gname" required value={g.name} placeholder="Navy chalk-stripe suit"
            onChange={(e) => set('name', e.target.value)} />
        </div>

        <div className="form-row">
          <div className="field">
            <label htmlFor="gcat">Category</label>
            <select id="gcat" value={g.category} onChange={(e) => pickCategory(e.target.value)}>
              {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="gloc">Lives in</label>
            <select id="gloc" value={g.location || ''} onChange={(e) => set('location', e.target.value)}>
              {wardrobeId && <option value="">Unassigned</option>}
              {LOCATIONS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          </div>
        </div>

        <div className="form-row">
          <div className="field">
            <label htmlFor="gbrand">Brand</label>
            <input id="gbrand" value={g.brand || ''} onChange={(e) => set('brand', e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="gsize">Size</label>
            <input id="gsize" value={g.size || ''} placeholder="e.g. Boys 14, 36S" onChange={(e) => set('size', e.target.value)} />
          </div>
        </div>

        <div className="form-row">
          <div className="field">
            <label htmlFor="gcolor">Main color</label>
            {(() => {
              const isCustom = customColor || (g.color && !COLORS.includes(g.color))
              return (
                <>
                  <select
                    id="gcolor"
                    value={isCustom ? '__custom__' : (g.color || '')}
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setCustomColor(true)
                      } else {
                        setCustomColor(false)
                        set('color', e.target.value)
                      }
                    }}
                  >
                    <option value="">—</option>
                    {COLORS.map((c) => <option key={c} value={c}>{c}</option>)}
                    <option value="__custom__">Custom…</option>
                  </select>
                  {isCustom && (
                    <input
                      aria-label="Custom color" placeholder="e.g. Teal, Heather gray"
                      value={COLORS.includes(g.color) ? '' : (g.color || '')}
                      onChange={(e) => set('color', e.target.value)}
                      style={{ marginTop: 6 }}
                    />
                  )}
                </>
              )
            })()}
          </div>
          <div className="field">
            <label htmlFor="gpat">Pattern</label>
            <input id="gpat" value={g.pattern || ''} placeholder="Solid, stripe, check…" onChange={(e) => set('pattern', e.target.value)} />
          </div>
        </div>

        <div className="form-row">
          <div className="field">
            <label htmlFor="gmat">Material</label>
            <input id="gmat" value={g.material || ''} placeholder="Wool, cotton…" onChange={(e) => set('material', e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="gstat">Status</label>
            <select id="gstat" value={g.status} onChange={(e) => set('status', e.target.value)}>
              {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
        </div>

        <div className="field">
          <label>Dress code</label>
          <div className="seg">
            {FORMALITY.map((f) => (
              <button type="button" key={f.id} className={g.formality === f.id ? 'active' : ''}
                onClick={() => set('formality', f.id)}>{f.label}</button>
            ))}
          </div>
        </div>

        <div className="field">
          <label>Weight</label>
          <div className="seg">
            {WARMTH.map((w) => (
              <button type="button" key={w.id} className={g.warmth === w.id ? 'active' : ''}
                onClick={() => set('warmth', w.id)}>{w.label}</button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="gnotes">Notes</label>
          <textarea id="gnotes" value={g.notes || ''} placeholder="Where you bought it, what it pairs with…"
            onChange={(e) => set('notes', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="gfit">Fit & tailoring notes</label>
          <textarea id="gfit" value={g.fit_notes || ''} placeholder="Hemmed for seated length, sleeves shortened 2 in…"
            onChange={(e) => set('fit_notes', e.target.value)} />
        </div>

        {err && <p className="form-msg">{err}</p>}
        <div className="row">
          <button className="btn" disabled={busy}>{busy ? 'Saving…' : id ? 'Save changes' : 'Add to closet'}</button>
          <button type="button" className="btn ghost" onClick={() => navigate(-1)}>Cancel</button>
        </div>
      </form>
    </div>
  )
}
