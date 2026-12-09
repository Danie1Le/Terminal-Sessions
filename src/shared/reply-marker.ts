/**
 * The variable a reply's `claude` is started with (#62): a fresh random marker per send, which the
 * forwarder its hooks run passes on as `reply_marker`, so the app knows that reply's own hook
 * events from any other process's on the same session.
 */
export const REPLY_MARKER_ENV = 'TERMINAL_SESSIONS_REPLY';

/** A reply marker: 16 lowercase hex digits (8 random bytes). */
export const isReplyMarker = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
