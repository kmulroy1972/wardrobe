import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_KEY } from './config'

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  global: { headers: { 'X-Client-Info': 'wardrobe-web/switcher-v1' } },
})
