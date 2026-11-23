const NOMINATIM = 'https://nominatim.openstreetmap.org/search'
const PHOTON = 'https://photon.komoot.io/api/'

export const NOMINATIM_USER_AGENT =
  'GelosOS/1.0 (outlet scout; +https://staffs.gelosglobal.com)'

/** Rough Ghana bounds, used to drop foreign hits such as "Ghana Drive" in the US. */
const GHANA = { minLat: 4.5, maxLat: 11.2, minLon: -3.3, maxLon: 1.2 }

const ACCRA_BIAS = { lat: 5.6037, lon: -0.187 }

/** Local shorthand Nominatim treats as a house number or misses entirely. */
const QUERY_ALIASES: Record<string, string> = {
  '37': '37 Military Hospital, Accra',
  'osu re': 'Osu, Accra',
  'osu r.e': 'Osu, Accra',
  'osu residential': 'Osu, Accra',
}

const CITY_TOKENS = [
  'accra',
  'tema',
  'kumasi',
  'takoradi',
  'tamale',
  'cape coast',
  'koforidua',
  'sunyani',
  'bolgatanga',
]

export type GeocodeHit = {
  lat: number
  lon: number
  label: string | null
}

export type GeocodeResult =
  | { ok: true; hit: GeocodeHit }
  | { ok: false; reason: 'not_found' | 'unavailable' }

function inGhana(lat: number, lon: number) {
  return (
    lat >= GHANA.minLat &&
    lat <= GHANA.maxLat &&
    lon >= GHANA.minLon &&
    lon <= GHANA.maxLon
  )
}

function parseCoordinates(q: string): GeocodeHit | null {
  const m = q
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/)
  if (!m) return null
  let lat = Number(m[1])
  let lon = Number(m[2])
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  if (!inGhana(lat, lon) && inGhana(lon, lat)) {
    const swapped = lat
    lat = lon
    lon = swapped
  }
  if (!inGhana(lat, lon)) return null
  return { lat, lon, label: null }
}

function queryVariants(raw: string): string[] {
  const q = raw.trim().replace(/\s+/g, ' ')
  const out: string[] = []
  const add = (s: string) => {
    const t = s.trim()
    if (t.length < 2) return
    if (out.some((x) => x.toLowerCase() === t.toLowerCase())) return
    out.push(t)
  }

  const alias = QUERY_ALIASES[q.toLowerCase()]
  if (alias) add(alias)
  add(q)

  const lower = q.toLowerCase()
  const hasCity = CITY_TOKENS.some((city) => lower.includes(city))
  const hasGhana = lower.includes('ghana')
  if (!hasGhana) add(`${q}, Ghana`)
  if (!hasCity && !q.includes(',')) add(`${q}, Accra, Ghana`)

  return out.slice(0, 4)
}

type SearchOutcome = GeocodeHit | 'empty' | 'unavailable'

async function readJson(res: Response): Promise<unknown | 'unavailable'> {
  try {
    return await res.json()
  } catch {
    return 'unavailable'
  }
}

async function nominatimOnce(q: string): Promise<SearchOutcome> {
  const url = new URL(NOMINATIM)
  url.searchParams.set('format', 'json')
  url.searchParams.set('limit', '5')
  url.searchParams.set('countrycodes', 'gh')
  url.searchParams.set('q', q)

  let res: Response
  try {
    res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': NOMINATIM_USER_AGENT,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    return 'unavailable'
  }

  if (res.status === 429 || res.status >= 500) return 'unavailable'
  if (!res.ok) return 'unavailable'

  const data = await readJson(res)
  if (data === 'unavailable' || !Array.isArray(data) || data.length === 0) {
    return data === 'unavailable' ? 'unavailable' : 'empty'
  }

  for (const row of data) {
    if (!row || typeof row !== 'object') continue
    const rec = row as { lat?: string; lon?: string; display_name?: string }
    const lat = rec.lat != null ? Number(rec.lat) : NaN
    const lon = rec.lon != null ? Number(rec.lon) : NaN
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inGhana(lat, lon)) {
      continue
    }
    return {
      lat,
      lon,
      label: typeof rec.display_name === 'string' ? rec.display_name : null,
    }
  }

  return 'empty'
}

async function photonOnce(q: string): Promise<SearchOutcome> {
  const url = new URL(PHOTON)
  url.searchParams.set('q', q)
  url.searchParams.set('limit', '5')
  url.searchParams.set('lat', String(ACCRA_BIAS.lat))
  url.searchParams.set('lon', String(ACCRA_BIAS.lon))

  let res: Response
  try {
    res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': NOMINATIM_USER_AGENT,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    return 'unavailable'
  }

  if (res.status === 429 || res.status >= 500 || !res.ok) return 'unavailable'

  const data = await readJson(res)
  if (data === 'unavailable' || !data || typeof data !== 'object') {
    return 'unavailable'
  }

  const features = (data as { features?: unknown }).features
  if (!Array.isArray(features) || features.length === 0) return 'empty'

  for (const feature of features) {
    if (!feature || typeof feature !== 'object') continue
    const f = feature as {
      geometry?: { coordinates?: unknown }
      properties?: {
        name?: string
        city?: string
        state?: string
        country?: string
        countrycode?: string
      }
    }
    const code = f.properties?.countrycode?.toLowerCase()
    const country = f.properties?.country
    if (code !== 'gh' && country !== 'Ghana') continue
    const coords = f.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const lon = Number(coords[0])
    const lat = Number(coords[1])
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inGhana(lat, lon)) {
      continue
    }
    const label = [f.properties?.name, f.properties?.city, f.properties?.state, 'Ghana']
      .filter((part) => typeof part === 'string' && part.trim().length > 0)
      .join(', ')
    return { lat, lon, label: label || null }
  }

  return 'empty'
}

/**
 * Resolve a place name to a point in Ghana.
 * Nominatim is tried first (country-limited). Photon is only used when that misses,
 * which covers local names Nominatim leaves empty, such as "Osu RE".
 */
export async function geocodeInGhana(q: string): Promise<GeocodeResult> {
  const trimmed = q.trim()
  if (trimmed.length < 2) return { ok: false, reason: 'not_found' }

  const coords = parseCoordinates(trimmed)
  if (coords) return { ok: true, hit: coords }

  let sawEmpty = false
  let sawUnavailable = false
  let nominatimCalls = 0

  for (const variant of queryVariants(trimmed)) {
    if (nominatimCalls > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1100))
    }
    nominatimCalls += 1
    const hit = await nominatimOnce(variant)
    if (hit === 'empty') {
      sawEmpty = true
      continue
    }
    if (hit === 'unavailable') {
      sawUnavailable = true
      continue
    }
    return { ok: true, hit }
  }

  const photonQuery = QUERY_ALIASES[trimmed.toLowerCase()] ?? trimmed
  const photon = await photonOnce(photonQuery)
  if (photon === 'empty') sawEmpty = true
  else if (photon === 'unavailable') sawUnavailable = true
  else return { ok: true, hit: photon }

  if (sawEmpty) return { ok: false, reason: 'not_found' }
  if (sawUnavailable) return { ok: false, reason: 'unavailable' }
  return { ok: false, reason: 'not_found' }
}

export async function nominatimSearchFirst(q: string): Promise<GeocodeHit | null> {
  const result = await geocodeInGhana(q)
  return result.ok ? result.hit : null
}
