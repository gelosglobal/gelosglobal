import { auth, ensureAuthMongo } from '@/lib/auth'
import { geocodeInGhana } from '@/lib/nominatim-geocode'
import { headers } from 'next/headers'
import { NextResponse } from 'next/server'

export const runtime = 'nodejs'

async function requireSession() {
  await ensureAuthMongo()
  return await auth.api.getSession({
    headers: await headers(),
  })
}

/**
 * Server-side geocode (Nominatim). Use sparingly; throttle in production if needed.
 */
export async function GET(request: Request) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const q = new URL(request.url).searchParams.get('q')?.trim()
  if (!q || q.length < 2) {
    return NextResponse.json({ error: 'Missing or short query' }, { status: 400 })
  }
  if (q.length > 300) {
    return NextResponse.json({ error: 'Query too long' }, { status: 400 })
  }

  const result = await geocodeInGhana(q)
  if (!result.ok) {
    const unavailable = result.reason === 'unavailable'
    return NextResponse.json(
      { error: unavailable ? 'Geocoder is busy. Try again in a moment.' : 'No results' },
      { status: unavailable ? 503 : 404 },
    )
  }

  return NextResponse.json({
    lat: result.hit.lat,
    lon: result.hit.lon,
    label: result.hit.label,
  })
}
