/**
 * The local endpoint Claude Code's `type: "http"` hooks POST to (#6). Each accepted payload goes
 * through the hook adapter, and any event it yields (a Status, or a Code session ending) is passed on.
 *
 * Who can reach it:
 * - Bound to 127.0.0.1 only, never all interfaces, so nothing off this computer can connect (and
 *   Windows Firewall, which only asks about listeners on network interfaces, never prompts).
 * - Web pages can: a browser will POST to localhost. Every browser request carries an Origin header
 *   (a POST always does), and Claude Code's hooks send none, so any Origin is refused. A non-loopback
 *   Host header (DNS rebinding) and non-JSON content types are refused too.
 * - Other programs running as the user can post fake Status. No secret token in the URL: such a
 *   program could read the token from the same settings files, and the worst it can do is light the
 *   Indicator, so a token would add setup without adding protection.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { eventFromHook, type HookEvent } from './hook-adapter';

/** The one path hooks POST to; the full URL is `http://127.0.0.1:<port>/hooks` (README). */
export const HOOK_PATH = '/hooks';
/**
 * The header our hooks carry the Code session's Remote Control id in (#8; the installer fills it).
 * Its value is as untrusted as the body: the adapter checks it before it goes near a URL.
 */
export const BRIDGE_SESSION_HEADER = 'X-Claude-Bridge-Session';
/** The same name as Node's `req.headers` and a case-blind match see it: HTTP header names ignore letter case. */
export const BRIDGE_SESSION_HEADER_LOWER = BRIDGE_SESSION_HEADER.toLowerCase();
/** Largest accepted body. Stop carries the whole final reply, so this is generous; it only bounds memory. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** A request must arrive whole this fast; hooks post a small body in one go. Stops a stalled client holding a connection. */
export const REQUEST_TIMEOUT_MS = 5_000;
/** How often Node checks for requests past that timeout (its default, 30 s, would let them linger). */
export const TIMEOUT_CHECK_MS = 500;

/** A running hook endpoint. */
export interface HookServer {
  /** The port it listens on (the OS's pick when started with port 0). */
  port: number;
  /** The address it is bound to: always the loopback address. */
  address: string;
  close(): void;
}

/**
 * Listens for hook POSTs on 127.0.0.1:`port` and calls `onEvent` with each event a hook reports. Rejects
 * (e.g. `EADDRINUSE` when another program has the port) instead of starting.
 */
export function startHookServer(port: number, onEvent: (event: HookEvent) => void): Promise<HookServer> {
  const timeouts = { requestTimeout: REQUEST_TIMEOUT_MS, headersTimeout: REQUEST_TIMEOUT_MS, connectionsCheckingInterval: TIMEOUT_CHECK_MS };
  const server = createServer(timeouts, (req, res) => {
    const refusal = refuse(req, (server.address() as { port: number }).port);
    if (refusal) return reply(res, refusal);
    readBody(req, (body) => {
      if (body === null) return reply(res, 413);
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        return reply(res, 400);
      }
      // Answer first: the hook only needs to know it arrived.
      reply(res, 204);
      // Node joins a repeated header with ", ", which the adapter refuses like any other bad id.
      const codeSessionPageId = req.headers[BRIDGE_SESSION_HEADER_LOWER];
      const event = eventFromHook(payload, typeof codeSessionPageId === 'string' ? codeSessionPageId : undefined);
      if (event) onEvent(event);
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const { port, address } = server.address() as { port: number; address: string };
      resolve({ port, address, close: () => server.close() });
    });
  });
}

/** The status to refuse `req` with before reading its body, or null if it may go on. */
function refuse(req: IncomingMessage, port: number): number | null {
  if (req.url !== HOOK_PATH) return 404;
  if (req.method !== 'POST') return 405;
  const host = req.headers.host;
  if (req.headers.origin !== undefined || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) return 403;
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return 415;
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) return 413;
  return null;
}

/** Reads the body as text, keeping at most MAX_BODY_BYTES; `done(null)` if it was longer. */
function readBody(req: IncomingMessage, done: (body: string | null) => void) {
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  });
  req.on('end', () => done(size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString('utf8')));
  // A client that hangs up mid-body: nothing to answer, and the server keeps running.
  req.on('error', () => {});
}

function reply(res: ServerResponse, status: number) {
  res.writeHead(status).end();
}
