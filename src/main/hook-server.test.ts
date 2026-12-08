import { request } from 'node:http';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HookEvent } from './hook-adapter';
import { HOOK_PATH, MAX_BODY_BYTES, REQUEST_TIMEOUT_MS, TIMEOUT_CHECK_MS, startHookServer, type HookServer } from './hook-server';

const CRLF = '\r\n';

let server: HookServer;
let reported: HookEvent[];

beforeEach(async () => {
  reported = [];
  // Port 0: the OS picks a free one, so tests never clash with a running app.
  server = await startHookServer(0, (event) => reported.push(event));
});

afterEach(() => server.close());

interface Sent {
  method?: string;
  path?: string;
  headers?: Record<string, string | string[]>;
  body?: string | Buffer;
  host?: string;
}

/** Sends one request the way Claude Code's http hook does (POST, JSON), with `sent` overriding any part. */
function send(sent: Sent = {}): Promise<{ status: number; body: string }> {
  const body = sent.body ?? '{}';
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: sent.host ?? '127.0.0.1',
        port: server.port,
        method: sent.method ?? 'POST',
        path: sent.path ?? HOOK_PATH,
        headers: { 'content-type': 'application/json', ...sent.headers },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode!, body: text }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

const stop = JSON.stringify({
  session_id: 'abc123',
  cwd: '/Users/me/code/overlay',
  hook_event_name: 'Stop',
  last_assistant_message: 'All tests pass.\nDetails follow.',
});

describe('hook endpoint', () => {
  it('turns a real-shaped hook POST into a Status event and answers with an empty success', async () => {
    const res = await send({ body: stop, headers: { 'content-type': 'application/json; charset=utf-8' } });

    expect(res).toEqual({ status: 204, body: '' });
    expect(reported).toEqual([{ type: 'status', id: 'abc123', name: 'overlay', status: 'done', firstLine: 'All tests pass.', source: 'hook', page: 'https://claude.ai/code' }]);
  });

  it('passes the Remote Control id header on, so the Code session opens on its own page (#8)', async () => {
    await send({ body: stop, headers: { 'X-Claude-Bridge-Session': 'session_01AbCdEf' } });

    expect(reported).toMatchObject([{ id: 'abc123', page: 'https://claude.ai/code/session_01AbCdEf' }]);
  });

  it('opens the Code session list when the header is empty, as Claude Code sends it with Remote Control off', async () => {
    await send({ body: stop, headers: { 'X-Claude-Bridge-Session': '' } });

    expect(reported).toMatchObject([{ page: 'https://claude.ai/code' }]);
  });

  it('opens the Code session list when the header is repeated: two ids are no id', async () => {
    // Node's client sends an array as two header lines; the server sees them joined.
    await send({ body: stop, headers: { 'X-Claude-Bridge-Session': ['session_01AbCdEf', 'session_02GhIjKl'] } });

    expect(reported).toMatchObject([{ page: 'https://claude.ai/code' }]);
  });

  it('accepts an unknown hook event without reporting anything, so Claude Code sees no error', async () => {
    const res = await send({ body: JSON.stringify({ session_id: 'abc123', hook_event_name: 'PreToolUse' }) });

    expect(res.status).toBe(204);
    expect(reported).toEqual([]);
  });

  it.each([
    ['a GET', { method: 'GET', body: '' }, 405],
    ['a PUT', { method: 'PUT' }, 405],
    ['another path', { path: '/other' }, 404],
    ['a path under it', { path: `${HOOK_PATH}/x` }, 404],
    ['a query string', { path: `${HOOK_PATH}?x=1` }, 404],
    ['a body that is not JSON', { body: '{"session_id": "abc' }, 400],
    ['an empty body', { body: '' }, 400],
    ['a form post', { headers: { 'content-type': 'application/x-www-form-urlencoded' } }, 415],
    ['a text post', { headers: { 'content-type': 'text/plain' } }, 415],
    ['a browser page (Origin header)', { headers: { origin: 'https://example.com' } }, 403],
    ['a browser page with an opaque origin', { headers: { origin: 'null' } }, 403],
    ['another host name (DNS rebinding)', { headers: { host: `evil.example:1234` } }, 403],
  ])('rejects %s', async (_case, sent, status) => {
    const res = await send({ body: stop, ...sent });

    expect(res.status).toBe(status);
    expect(reported).toEqual([]);
  });

  it('accepts localhost as the host name too', async () => {
    const res = await send({ body: stop, headers: { host: `localhost:${server.port}` } });

    expect(res.status).toBe(204);
  });

  it('accepts a body of exactly the size cap', async () => {
    const padded = stop.slice(0, -1) + `,"pad":"${'x'.repeat(MAX_BODY_BYTES - stop.length - 9)}"}`;
    expect(Buffer.byteLength(padded)).toBe(MAX_BODY_BYTES);

    expect((await send({ body: padded })).status).toBe(204);
    expect(reported).toHaveLength(1);
  });

  it('rejects a body over the size cap, declared up front or not', async () => {
    const big = Buffer.alloc(MAX_BODY_BYTES + 1, ' ');

    expect((await send({ body: big })).status).toBe(413);
    expect((await send({ body: big, headers: { 'transfer-encoding': 'chunked' } })).status).toBe(413);
    expect(reported).toEqual([]);
  });

  it('keeps serving after a bad request and after a client gives up mid-body', async () => {
    await send({ body: 'not json' });
    await new Promise<void>((resolve) => {
      const req = request({ host: '127.0.0.1', port: server.port, method: 'POST', path: HOOK_PATH, headers: { 'content-length': '100' } });
      req.on('error', () => resolve());
      req.write('{"session_id"', () => {
        req.destroy();
        resolve();
      });
    });

    expect((await send({ body: stop })).status).toBe(204);
    expect(reported).toHaveLength(1);
  });

  /** How long the server leaves a client that sends `partial` and then stalls before it drops it. */
  async function stallDuration(partial: string): Promise<number> {
    const socket = connect(server.port, '127.0.0.1');
    const started = Date.now();
    socket.write(partial);
    socket.on('error', () => {});
    socket.resume();
    await new Promise((resolve) => socket.on('close', resolve));
    return Date.now() - started;
  }

  it('drops a client that stalls mid-body after the request timeout, not much later', async () => {
    const elapsed = await stallDuration(
      `POST ${HOOK_PATH} HTTP/1.1${CRLF}Host: 127.0.0.1:${server.port}${CRLF}Content-Type: application/json${CRLF}Content-Length: 100${CRLF}${CRLF}{"session_id"`,
    );

    expect(elapsed).toBeGreaterThanOrEqual(REQUEST_TIMEOUT_MS - 50);
    expect(elapsed).toBeLessThan(REQUEST_TIMEOUT_MS + 2 * TIMEOUT_CHECK_MS);
  }, REQUEST_TIMEOUT_MS + 5_000);

  it('drops a client that stalls mid-headers after the request timeout, not much later', async () => {
    const elapsed = await stallDuration(`POST ${HOOK_PATH} HTTP/1.1${CRLF}Host: 127.0.0.1:${server.port}${CRLF}Content-Ty`);

    expect(elapsed).toBeGreaterThanOrEqual(REQUEST_TIMEOUT_MS - 50);
    expect(elapsed).toBeLessThan(REQUEST_TIMEOUT_MS + 2 * TIMEOUT_CHECK_MS);
  }, REQUEST_TIMEOUT_MS + 5_000);

  it('listens on the loopback address only', () => {
    expect(server.address).toBe('127.0.0.1');
  });

  it('refuses connections on this computer’s network addresses', async () => {
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    if (!lan) return; // No network interface to try (e.g. an offline CI runner).

    await expect(send({ host: lan, body: stop })).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('reports a taken port instead of starting', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const taken = (blocker.address() as AddressInfo).port;
    const onStatus = vi.fn();

    await expect(startHookServer(taken, onStatus)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    blocker.close();
  });
});
