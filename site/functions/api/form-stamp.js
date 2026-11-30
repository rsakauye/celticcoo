// Issues the signed fill-time stamp for the event and vendor forms.
// Uses TURNSTILE_SECRET. Does not create a key.

import { issueFormStamp } from '../../src/lib/form-stamp.js';

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET', 'cache-control': 'no-store' } });
  }
  const kind = new URL(request.url).searchParams.get('kind');
  const stamp = await issueFormStamp(env, kind);
  if (!stamp) {
    return Response.json({ ok: false, code: 'stamp_not_configured' }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
  return Response.json({ ok: true, stamp }, { headers: { 'cache-control': 'no-store' } });
}
