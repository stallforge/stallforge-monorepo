export const FAKE = {
  apiKey: 'fake-api-key-for-tests-only-0001',
  from: 'Shop <orders@shop.example>',
};

export type Sent = {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
};

type Fault = {
  mode: 'status' | 'before' | 'lose-answer';
  status?: number;
  body?: unknown;
};

export type FakeResend = {
  fetchImpl: (url: URL, init: RequestInit) => Promise<Response>;
  requests: Sent[];
  fault: (mode: Fault['mode'], answer?: { status?: number; body?: unknown }) => void;
  reset: () => void;
};

export function createFakeResend(): FakeResend {
  const requests: Sent[] = [];
  const faults: Fault[] = [];
  let nextId = 1;

  async function fetchImpl(url: URL, init: RequestInit): Promise<Response> {
    if (url.hostname !== 'api.resend.com') throw new Error(`unexpected host ${url.hostname}`);

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? init.body : undefined;
    const request: Sent = { method, url: String(url), path: url.pathname, headers, body };
    requests.push(request);

    const fault = faults.shift();
    if (fault?.mode === 'before') throw new TypeError('fetch failed');
    if (fault?.mode === 'status') {
      return new Response(JSON.stringify(fault.body ?? {}), {
        status: fault.status ?? 500,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (fault?.mode === 'lose-answer') {
      // Recorded as accepted by the provider; the transport answer is lost.
      throw new TypeError('fetch failed');
    }

    const id = `fake-id-${nextId}`;
    nextId += 1;
    return new Response(JSON.stringify({ id }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  return {
    fetchImpl,
    requests,
    fault(mode, answer = {}) {
      faults.push({ mode, status: answer.status, body: answer.body });
    },
    reset() {
      requests.length = 0;
      faults.length = 0;
      nextId = 1;
    },
  };
}
