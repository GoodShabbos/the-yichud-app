// Serves the website and sends its notifications. Settings are Cloudflare secrets: see .env.worker.
import { pushRequest } from './push.js';

async function sendWaiting(env) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/take_outbox`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ p_key: env.OUTBOX_KEY }),
  });
  if (!r.ok) throw new Error(`outbox ${r.status}`);
  const results = await Promise.allSettled((await r.json()).map(async (m) => {
    const { url, ...init } = await pushRequest(m, { kind: m.kind }, env);
    const sent = await fetch(url, init);
    if (!sent.ok) throw new Error(`push ${sent.status}`);
  }));
  for (const x of results) if (x.status === 'rejected') console.error(String(x.reason));
}

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== '/notify') return env.ASSETS.fetch(request);
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    ctx.waitUntil(sendWaiting(env));
    return new Response(null, { status: 202 });
  },
  // Every minute, for requests whose time ran out and anything missed.
  async scheduled(_event, env, ctx) { ctx.waitUntil(sendWaiting(env)); },
};
