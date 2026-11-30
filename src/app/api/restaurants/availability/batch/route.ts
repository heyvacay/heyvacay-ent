import {
  AVAILABILITY_BATCH_MAX,
  AVAILABILITY_CONCURRENCY,
  availabilityFor,
} from '@/lib/diningAvailability.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Availability for many restaurants in ONE request, streamed back as NDJSON —
 * one line per restaurant, written the moment its answer lands:
 *
 *   {"restaurantId":"123","availability":{…}}
 *
 * Upstream calls run through a small worker pool (AVAILABILITY_CONCURRENCY) and
 * share the short-lived server cache with the single-restaurant route. This
 * replaces one browser request per result card (which the browser queues six
 * at a time) with a single stream the results grid fills in progressively.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const ids = Array.isArray(body.restaurantIds)
    ? [...new Set(body.restaurantIds.map((x) => String(x || '')).filter(Boolean))].slice(
        0,
        AVAILABILITY_BATCH_MAX
      )
    : [];
  const date = String(body.date || '');
  const time = String(body.time || '19:00');
  const partySize = Number(body.partySize) || 2;
  if (!ids.length || !date) {
    return Response.json({ error: 'restaurantIds and date are required.' }, { status: 400 });
  }

  const enc = new TextEncoder();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let next = 0;
      const worker = async () => {
        while (!cancelled && next < ids.length) {
          const restaurantId = ids[next++];
          let line: string;
          try {
            const availability = await availabilityFor({ restaurantId, date, time, partySize });
            line = JSON.stringify({ restaurantId, availability });
          } catch {
            line = JSON.stringify({ restaurantId, availability: null });
          }
          if (cancelled) return;
          try {
            controller.enqueue(enc.encode(line + '\n'));
          } catch {
            cancelled = true;
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(AVAILABILITY_CONCURRENCY, ids.length) }, worker)
      );
      if (!cancelled) controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      // Stop proxies (nginx/ALB) buffering the stream into one late chunk.
      'X-Accel-Buffering': 'no',
    },
  });
}
