import { auth, ensureAuthMongo } from '@/lib/auth'
import { geocodeInGhana } from '@/lib/nominatim-geocode'
import {
  buildAroundQuery,
  OVERPASS_INTERPRETERS,
  OVERPASS_USER_AGENT,
  parseOverpassElements,
  type OverpassScanCategory,
} from '@/lib/sf-overpass'
import { headers } from 'next/headers'
import { NextResponse } from 'next/server'
import { z } from 'zod'

export const runtime = 'nodejs'

const categoryEnum = z.enum([
  'pharmacy',
  'dentist',
  'supermarket',
  'mall_plaza',
])

const bodySchema = z
  .object({
    locationQuery: z.string().max(300).optional(),
    latitude: z.coerce.number().min(-90).max(90).optional(),
    longitude: z.coerce.number().min(-180).max(180).optional(),
    radiusMeters: z.coerce.number().min(200).max(8000).default(2500),
    categories: z.array(categoryEnum).min(1).max(4),
  })
  .superRefine((d, ctx) => {
    const hasLat = d.latitude !== undefined
    const hasLon = d.longitude !== undefined
    if (hasLat !== hasLon) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide both latitude and longitude, or use locationQuery',
        path: ['latitude'],
      })
    }
    const hasPair = hasLat && hasLon
    const q = d.locationQuery?.trim()
    const hasQ = q != null && q.length >= 2
    if (!hasPair && !hasQ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Enter a location to search or provide coordinates',
        path: ['locationQuery'],
      })
    }
  })

async function requireSession() {
  await ensureAuthMongo()
  return await auth.api.getSession({
    headers: await headers(),
  })
}

async function fetchOverpass(overpassQl: string): Promise<Response | null> {
  const body = new URLSearchParams({ data: overpassQl }).toString()
  let last: Response | null = null

  for (const url of OVERPASS_INTERPRETERS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': OVERPASS_USER_AGENT,
          Accept: 'application/json',
        },
        body,
        cache: 'no-store',
        signal: AbortSignal.timeout(16_000),
      })
      if (res.ok) return res
      last = res
      if (res.status !== 429 && res.status < 500) return res
      void res.body?.cancel()
    } catch {
      last = null
    }
  }

  return last
}

export async function POST(request: Request) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', details: parsed.error.flatten() },
      { status: 400 },
    )
  }

  const d = parsed.data
  let lat: number
  let lon: number
  let geocodedLabel: string | null = null

  if (d.latitude !== undefined && d.longitude !== undefined) {
    lat = d.latitude
    lon = d.longitude
  } else {
    const q = d.locationQuery!.trim()
    const geo = await geocodeInGhana(q)
    if (!geo.ok) {
      const unavailable = geo.reason === 'unavailable'
      return NextResponse.json(
        {
          error: unavailable
            ? 'Geocoder is busy. Try that area again in a moment.'
            : 'Could not geocode that location',
        },
        { status: unavailable ? 503 : 404 },
      )
    }
    lat = geo.hit.lat
    lon = geo.hit.lon
    geocodedLabel = geo.hit.label
  }

  const overpassQl = buildAroundQuery(
    lat,
    lon,
    d.radiusMeters,
    d.categories as OverpassScanCategory[],
  )

  const res = await fetchOverpass(overpassQl)
  if (!res) {
    return NextResponse.json(
      { error: 'Overpass request failed' },
      { status: 502 },
    )
  }

  if (!res.ok) {
    return NextResponse.json(
      { error: 'Overpass returned an error' },
      { status: 502 },
    )
  }

  let json: unknown
  try {
    json = await res.json()
  } catch {
    return NextResponse.json(
      { error: 'Invalid Overpass response' },
      { status: 502 },
    )
  }

  const pois = parseOverpassElements(json, d.categories as OverpassScanCategory[])

  return NextResponse.json({
    center: { lat, lon },
    radiusMeters: d.radiusMeters,
    geocodedLabel,
    count: pois.length,
    pois,
  })
}
