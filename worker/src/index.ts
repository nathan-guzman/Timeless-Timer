import {
  buildPushPayload,
  type PushSubscription as WebPushSubscription,
} from '@block65/webcrypto-web-push';

// ---- Types ----

interface Env {
  TIMER_DO: DurableObjectNamespace;
  VAPID_SUBJECT: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
}

interface TimerRequest {
  subscription: WebPushSubscription;
  targetTime: number;
}

// ---- CORS ----

const ALLOWED_ORIGINS = [
  'https://nathan-guzman.github.io',
  'https://nathanguzman.com',
];

function corsHeaders(request: Request): HeadersInit {
  const origin = request.headers.get('Origin') || '';
  const allowed =
    ALLOWED_ORIGINS.includes(origin) || origin.startsWith('http://localhost')
      ? origin
      : ALLOWED_ORIGINS[0];

  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

function respond(request: Request, body: string | null, init: ResponseInit = {}): Response {
  return new Response(body, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init.headers,
      ...corsHeaders(request),
    },
  });
}

// ---- Worker ----

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return respond(request, null, { status: 204 });
    }

    const url = new URL(request.url);

    if (url.pathname === '/timer' && request.method === 'POST') {
      try {
        const body = (await request.json()) as TimerRequest;

        if (!body.subscription?.endpoint || !body.subscription?.keys || !body.targetTime) {
          return respond(request, JSON.stringify({ error: 'Missing required fields' }), { status: 400 });
        }

        const maxFuture = Date.now() + 24 * 60 * 60 * 1000;
        if (body.targetTime > maxFuture || body.targetTime <= Date.now()) {
          return respond(request, JSON.stringify({ error: 'Invalid targetTime' }), { status: 400 });
        }

        const id = env.TIMER_DO.idFromName(body.subscription.endpoint);
        const stub = env.TIMER_DO.get(id);

        const doResponse = await stub.fetch(
          new Request('https://do/set', {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json' },
          })
        );
        const result = await doResponse.text();
        return respond(request, result, { status: doResponse.status });
      } catch {
        return respond(request, JSON.stringify({ error: 'Internal error' }), { status: 500 });
      }
    }

    if (url.pathname === '/timer' && request.method === 'DELETE') {
      try {
        const body = (await request.json()) as { endpoint: string };
        if (!body.endpoint) {
          return respond(request, JSON.stringify({ error: 'Missing endpoint' }), { status: 400 });
        }

        const id = env.TIMER_DO.idFromName(body.endpoint);
        const stub = env.TIMER_DO.get(id);

        const doResponse = await stub.fetch(
          new Request('https://do/cancel', { method: 'DELETE' })
        );
        const result = await doResponse.text();
        return respond(request, result, { status: doResponse.status });
      } catch {
        return respond(request, JSON.stringify({ error: 'Internal error' }), { status: 500 });
      }
    }

    return respond(request, JSON.stringify({ error: 'Not found' }), { status: 404 });
  },
};

// ---- Durable Object ----

export class TimerDurableObject implements DurableObject {
  private state: DurableObjectState;
  private env: Env;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/set' && request.method === 'POST') {
      const body = (await request.json()) as TimerRequest;

      await this.state.storage.put('subscription', body.subscription);
      await this.state.storage.put('targetTime', body.targetTime);
      await this.state.storage.setAlarm(body.targetTime);

      return new Response(JSON.stringify({ ok: true, targetTime: body.targetTime }));
    }

    if (url.pathname === '/cancel' && request.method === 'DELETE') {
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
      return new Response(JSON.stringify({ ok: true, cancelled: true }));
    }

    return new Response('Not found', { status: 404 });
  }

  async alarm(): Promise<void> {
    const subscription = await this.state.storage.get<WebPushSubscription>('subscription');
    if (!subscription) return;

    try {
      const payload = await buildPushPayload(
        {
          data: JSON.stringify({
            title: 'Timeless',
            body: 'On to the next thing',
            tag: 'timeless-done',
          }),
          options: {
            ttl: 60,
            urgency: 'high',
          },
        },
        subscription,
        {
          subject: this.env.VAPID_SUBJECT,
          publicKey: this.env.VAPID_PUBLIC_KEY,
          privateKey: this.env.VAPID_PRIVATE_KEY,
        }
      );

      const response = await fetch(subscription.endpoint, payload);

      if (response.status === 410 || response.status === 404) {
        await this.state.storage.deleteAll();
        return;
      }

      if (!response.ok) {
        console.error(`Push failed: ${response.status} ${response.statusText}`);
        throw new Error(`Push failed: ${response.status}`);
      }
    } catch (err) {
      console.error('Failed to send push:', err);
      throw err; // Triggers automatic retry
    }

    await this.state.storage.deleteAll();
  }
}
