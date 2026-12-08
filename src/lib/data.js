import { supabase } from './supabase'
import { photoToBase64, processPhoto } from './image'
import { DEFAULT_FIT_NOTES } from './constants'
import { PRIVATE_PHOTO_BUCKET, PRIVATE_PHOTO_PREFIX } from './wardrobePhotos'

function forWardrobe(query, wardrobeId) {
  return wardrobeId ? query.eq('wardrobe_id', wardrobeId) : query.is('wardrobe_id', null)
}

export async function listWardrobes() {
  const { data, error } = await supabase.from('wardrobes').select('id, display_name').order('display_name')
  if (error) throw error
  return data
}

export async function listGarments(wardrobeId) {
  const { data, error } = await forWardrobe(supabase.from('garments').select('*'), wardrobeId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return data
}

export async function getGarment(id, wardrobeId) {
  const { data, error } = await forWardrobe(supabase.from('garments').select('*').eq('id', id), wardrobeId).single()
  if (error) throw error
  return data
}

export async function saveGarment(fields, id, wardrobeId) {
  const q = id
    ? forWardrobe(supabase.from('garments').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', id), wardrobeId)
    : supabase.from('garments').insert({ ...fields, wardrobe_id: wardrobeId ?? null })
  const { data, error } = await q.select().single()
  if (error) throw error
  return data
}

export async function deleteGarment(garment, wardrobeId) {
  const urls = [garment.photo_url, ...(garment.photos || [])].filter(Boolean)
  const { error } = await forWardrobe(supabase.from('garments').delete().eq('id', garment.id), wardrobeId).select('id').single()
  if (error) throw error
  // Database state is authoritative. Remove the row first so a failed delete
  // (for example, because a saved outfit still references it) never destroys
  // photos that the catalog still needs.
  await removePhotos(urls).catch((photoError) => {
    console.warn('Garment deleted, but its stored photos could not be removed.', photoError)
  })
}

export async function markWorn(garment, wardrobeId) {
  const today = new Date().toISOString().slice(0, 10)
  const update = supabase.from('garments')
    .update({ times_worn: (garment.times_worn || 0) + 1, last_worn: today })
    .eq('id', garment.id)
  const { data, error } = await forWardrobe(update, wardrobeId).select()
    .single()
  if (error) throw error
  return data
}

export async function uploadPhoto(userId, file, wardrobeId, garmentId) {
  const blob = await processPhoto(file)
  const folder = wardrobeId ? `${userId}/${wardrobeId}/${garmentId}` : userId
  const path = `${folder}/${crypto.randomUUID()}.jpg`
  const storage = supabase.storage.from(wardrobeId ? PRIVATE_PHOTO_BUCKET : 'garments')
  const { error } = await storage.upload(path, blob, {
    contentType: 'image/jpeg',
  })
  if (error) throw error
  if (wardrobeId) return PRIVATE_PHOTO_PREFIX + path
  const { data } = storage.getPublicUrl(path)
  return data.publicUrl
}

export async function removePhotos(references) {
  const privatePaths = references
    .filter((url) => url.startsWith(PRIVATE_PHOTO_PREFIX))
    .map((url) => url.slice(PRIVATE_PHOTO_PREFIX.length))
  if (privatePaths.length) {
    const { error } = await supabase.storage.from(PRIVATE_PHOTO_BUCKET).remove(privatePaths)
    if (error) throw error
  }
  const paths = references
    .filter((url) => !url.startsWith(PRIVATE_PHOTO_PREFIX))
    .map((url) => {
      const marker = '/garments/'
      const i = url.lastIndexOf(marker)
      return i === -1 ? null : decodeURIComponent(url.slice(i + marker.length))
    })
    .filter(Boolean)
  if (paths.length) {
    const { error } = await supabase.storage.from('garments').remove(paths)
    if (error) throw error
  }
}

export async function reconcileFailedGarmentSave(garmentId, uploadedUrls, wardrobeId) {
  if (!garmentId || uploadedUrls.length === 0) return null

  const lookup = supabase.from('garments').select('id, photo_url, photos').eq('id', garmentId)
  const { data, error } = await forWardrobe(lookup, wardrobeId).maybeSingle()

  // A failed verification is still ambiguous. Preserve the uploads instead of
  // risking a catalog row that points at deleted objects.
  if (error) return null

  const referenced = new Set([data?.photo_url, ...(data?.photos || [])].filter(Boolean))
  const unreferenced = uploadedUrls.filter((url) => !referenced.has(url))
  if (unreferenced.length) await removePhotos(unreferenced)

  return data && uploadedUrls.every((url) => referenced.has(url)) ? data : null
}

export async function listOutfits(wardrobeId) {
  const lookup = supabase.from('outfits').select('*, outfit_items(id, slot, position, garment:garments(*))')
  const { data, error } = await forWardrobe(lookup, wardrobeId).order('created_at', { ascending: false })
  if (error) throw error
  return data
}

export async function saveOutfit({ name, occasion, location, notes, items }, wardrobeId) {
  const { data: outfit, error } = await supabase
    .from('outfits')
    .insert({ name, occasion, location, notes, wardrobe_id: wardrobeId ?? null })
    .select()
    .single()
  if (error) throw error
  const rows = items.map((it, i) => ({
    outfit_id: outfit.id,
    garment_id: it.g.id,
    slot: it.slot,
    position: i,
  }))
  const { error: e2 } = await supabase.from('outfit_items').insert(rows)
  if (e2) {
    const { data: savedItems, error: verificationError } = await supabase
      .from('outfit_items')
      .select('garment_id, slot, position')
      .eq('outfit_id', outfit.id)

    const insertCommitted = !verificationError && savedItems?.length === rows.length && rows.every(
      (row) => savedItems.some((saved) => (
        saved.garment_id === row.garment_id && saved.slot === row.slot && saved.position === row.position
      )),
    )
    if (insertCommitted) return outfit

    // Only delete the header after a successful read proves that no item rows
    // committed. A failed verification is ambiguous, so preserve recoverable data.
    if (!verificationError && savedItems?.length === 0) {
      const { error: cleanupError } = await forWardrobe(supabase.from('outfits').delete().eq('id', outfit.id), wardrobeId)
      if (cleanupError) {
        throw new Error(`${e2.message || 'Could not save outfit'}; cleanup also failed: ${cleanupError.message}`)
      }
    }
    throw e2
  }
  return outfit
}

export async function deleteOutfit(id, wardrobeId) {
  const { error } = await forWardrobe(supabase.from('outfits').delete().eq('id', id), wardrobeId)
  if (error) throw error
}

export async function getProfile(userId, { createIfMissing = true, wardrobeId } = {}) {
  if (wardrobeId) {
    const { data, error } = await supabase.from('wardrobes').select('*').eq('id', wardrobeId).eq('user_id', userId).single()
    if (error) throw error
    return data
  }
  const { data, error } = await supabase.from('profiles').select('*').eq('user_id', userId).maybeSingle()
  if (error) throw error
  if (data) return data
  if (!createIfMissing) {
    return { user_id: userId, fit_notes: DEFAULT_FIT_NOTES, sizes: {} }
  }
  // No profile visible — confirm the session is still valid server-side
  // before writing anything; a dead token gets cleared instead.
  const { error: userErr } = await supabase.auth.getUser()
  if (userErr) {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
    throw new Error('Your sign-in was out of date — please sign in again.')
  }
  const fresh = { user_id: userId, fit_notes: DEFAULT_FIT_NOTES, sizes: {} }
  const { data: created, error: e2 } = await supabase
    .from('profiles')
    .upsert(fresh, { onConflict: 'user_id' })
    .select()
    .single()
  if (e2) throw e2
  return created
}

export async function saveProfile(userId, fields, wardrobeId) {
  const update = supabase
    .from(wardrobeId ? 'wardrobes' : 'profiles')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
  const { data, error } = await (wardrobeId ? update.eq('id', wardrobeId) : update).select().single()
  if (error) throw error
  return data
}

export async function listWishlist(wardrobeId) {
  const { data, error } = await forWardrobe(supabase.from('wishlist').select('*'), wardrobeId).order('created_at', { ascending: false })
  if (error) throw error
  return data
}

export async function addWishlistItem(fields, wardrobeId) {
  const { data, error } = await supabase.from('wishlist').insert({ ...fields, wardrobe_id: wardrobeId ?? null }).select().single()
  if (error) throw error
  return data
}

export async function updateWishlistItem(id, fields, wardrobeId) {
  const { data, error } = await forWardrobe(supabase.from('wishlist').update(fields).eq('id', id), wardrobeId).select().single()
  if (error) throw error
  return data
}

export async function deleteWishlistItem(id, wardrobeId) {
  const { error } = await forWardrobe(supabase.from('wishlist').delete().eq('id', id), wardrobeId)
  if (error) throw error
}

export async function askStylist({ question, wardrobe, outfits, wishlist, weather, profile, history, separateWardrobe }) {
  const { data, error } = await supabase.functions.invoke('stylist', {
    body: { question, wardrobe, outfits, wishlist, weather, profile, history, separateWardrobe },
  })
  if (error) throw error
  return data
}

// Accepts one file/blob or an array (e.g. garment shot + label close-up);
// up to three photos of the same garment are sent for one analysis.
export async function analyzePhoto(files) {
  const list = (Array.isArray(files) ? files : [files]).slice(0, 3)
  const images = []
  for (const f of list) images.push(await photoToBase64(f))
  const { data, error } = await supabase.functions.invoke('analyze-garment', {
    body: { images },
  })
  if (error) throw error
  return data
}

// ——— AI key management (stored in the user's private_settings row) ———

export async function aiKeyIsSet(userId) {
  const { data, error } = await supabase
    .from('private_settings')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return Boolean(data)
}

export async function saveAiKey(userId, key) {
  const { error } = await supabase
    .from('private_settings')
    .upsert({ user_id: userId, anthropic_api_key: key, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (error) throw error
}

export async function clearAiKey(userId) {
  const { error } = await supabase.from('private_settings').delete().eq('user_id', userId)
  if (error) throw error
}
