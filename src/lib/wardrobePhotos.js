import { supabase } from './supabase'

export const PRIVATE_PHOTO_PREFIX = 'wardrobe-photo:'
export const PRIVATE_PHOTO_BUCKET = 'wardrobe-photos'

export async function resolvePhoto(reference) {
  if (!reference?.startsWith(PRIVATE_PHOTO_PREFIX)) return reference

  const path = reference.slice(PRIVATE_PHOTO_PREFIX.length)
  const { data, error } = await supabase.storage.from(PRIVATE_PHOTO_BUCKET).createSignedUrl(path, 3600)
  if (error) throw error
  return data.signedUrl
}
