import { createContext, useContext } from 'react'

export const WardrobeContext = createContext(null)
export const useWardrobe = () => useContext(WardrobeContext)
export const useWardrobeId = () => useWardrobe()?.id ?? null
