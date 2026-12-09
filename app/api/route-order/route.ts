import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUser } from "@/lib/supabase-server";
import { full } from "@/lib/maps";
import { bestOrder, km, pathCost } from "@/lib/route";

export const runtime = "nodejs";
export const maxDuration = 60;

type In = { id: string; address: string; area?: string | null; after?: string[] };
type Start = { lat: number; lng: number } | { address: string; area?: string | null } | null;
const MAX = 24; // Google's limit for one live-traffic table

/**
 * Sorts stops so each one is the closest to the last, starting from where the driver is:
 * the shortest total drive, no going back and forth. Traffic doesn't change the order;
 * Google Maps still picks the best roads between the stops.
 * With GOOGLE_MAPS_API_KEY: real road distances (Google Routes API).
 * Without it: straight-line distance (free map lookup).
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { start, stops } = (await req.json()) as { start: Start; stops: In[] };
  const list = (stops || []).filter((s) => s.address?.trim());
  const noAddr = (stops || []).filter((s) => !s.address?.trim()).map((s) => s.id);
  if (list.length < 2) return NextResponse.json({ order: [...list.map((s) => s.id), ...noAddr], traffic: false });

  const key = process.env.GOOGLE_MAPS_API_KEY;
  try {
    const order: string[] = [];
    let meters = 0;
    let from: Start = start;
    let roads = !!key;
    // Over 24 stops: sort in groups of 24, each group starting where the last one ended
    for (let i = 0; i < list.length; i += MAX) {
      const chunk = list.slice(i, i + MAX);
      const ids = new Set(chunk.map((s) => s.id));
      let cost: number[][];
      if (key) {
        try { cost = await googleCost(key, from, chunk); }
        catch { cost = await distanceCost(auth.supabase, from, chunk); roads = false; }
      } else cost = await distanceCost(auth.supabase, from, chunk);
      const idx = new Map(chunk.map((s, k) => [s.id, k + 1]));
      const after = [[], ...chunk.map((s) => (s.after || []).filter((a) => ids.has(a)).map((a) => idx.get(a)!))];
      const best = bestOrder(cost, after);
      meters += pathCost(cost, best);
      best.forEach((k) => order.push(chunk[k - 1].id));
      const last = chunk[best[best.length - 1] - 1];
      from = { address: last.address, area: last.area };
    }
    return NextResponse.json({ order: [...order, ...noAddr], roads, miles: Math.round((meters / 1609.34) * 10) / 10 });
  } catch (e: any) {
    return NextResponse.json({ error: e.message || "Couldn't sort the stops" }, { status: 502 });
  }
}

function waypoint(p: NonNullable<Start> | In) {
  if ("lat" in p) return { waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } } };
  return { waypoint: { address: full(p.address, p.area) } };
}

/** Road distances in meters. Row 0 is the start; rows/columns 1..n are the stops. */
async function googleCost(key: string, start: Start, stops: In[]): Promise<number[][]> {
  const n = stops.length;
  const origins = start ? [waypoint(start), ...stops.map(waypoint)] : stops.map(waypoint);
  const off = start ? 0 : 1; // with no start, row 0 costs nothing
  const r = await fetch("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "originIndex,destinationIndex,distanceMeters,condition" },
    body: JSON.stringify({ origins, destinations: stops.map(waypoint), travelMode: "DRIVE" }),
  });
  if (!r.ok) throw new Error("Google distances failed: " + (await r.text()).slice(0, 200));
  const rows = (await r.json()) as any[];
  const BIG = 500_000; // no road found: put it last
  const cost: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j): number => (i === j || j === 0 ? 0 : i === 0 && !start ? 0 : BIG)));
  for (const e of rows) {
    const i = (e.originIndex ?? 0) + off, j = (e.destinationIndex ?? 0) + 1;
    if (e.condition === "ROUTE_EXISTS" && e.distanceMeters != null) cost[i][j] = Number(e.distanceMeters) || 0;
  }
  return cost;
}

/** Without Google: meters, from straight-line distance with a bit added for turns. */
async function distanceCost(s: SupabaseClient, start: Start, stops: In[]): Promise<number[][]> {
  const pts = await Promise.all(stops.map((x) => geocode(s, full(x.address, x.area))));
  const st = !start ? null : "lat" in start ? start : await geocode(s, full(start.address, start.area));
  const sec = (a: any, b: any) => (a && b ? km(a, b) * 1.3 * 1000 : 500_000); // address not found: put it last
  const n = stops.length;
  return Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => {
    if (j === 0 || i === j) return 0;
    if (i === 0) return st ? sec(st, pts[j - 1]) : 0;
    return sec(pts[i - 1], pts[j - 1]);
  }));
}

async function geocode(s: SupabaseClient, q: string): Promise<{ lat: number; lng: number } | null> {
  const k = q.toLowerCase().replace(/\s+/g, " ").trim();
  const { data } = await s.from("geo_cache").select("lat, lng").eq("q", k).maybeSingle();
  if (data) return data.lat == null ? null : { lat: data.lat, lng: data.lng };
  try {
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1&lat=41.05&lon=-74.1`, { headers: { "User-Agent": "SpitzersExpress/1.0" } });
    const f = r.ok ? (await r.json()).features?.[0] : null;
    const p = f ? { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] } : null;
    await s.from("geo_cache").upsert({ q: k, lat: p?.lat ?? null, lng: p?.lng ?? null });
    return p;
  } catch {
    return null;
  }
}
