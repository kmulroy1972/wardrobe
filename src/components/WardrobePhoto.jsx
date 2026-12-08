import { useEffect, useState } from 'react'
import { PRIVATE_PHOTO_PREFIX, resolvePhoto } from '../lib/wardrobePhotos'

function PrivatePhoto({ source, alt, ...props }) {
  const [url, setUrl] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    resolvePhoto(source).then((value) => {
      if (active) {
        setUrl(value)
        setFailed(false)
      }
    }).catch(() => {
      if (active) setFailed(true)
    })
    return () => { active = false }
  }, [source])

  if (failed) return <span className="photo-feedback">Photo unavailable</span>
  return url
    ? <img {...props} src={url} alt={alt} onError={() => setFailed(true)} />
    : <span className="photo-feedback" role="status">Loading photo…</span>
}

export default function WardrobePhoto({ src, alt, ...props }) {
  if (src?.startsWith(PRIVATE_PHOTO_PREFIX)) {
    return <PrivatePhoto key={src} source={src} alt={alt} {...props} />
  }
  return <img {...props} src={src} alt={alt} />
}
