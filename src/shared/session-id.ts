/**
 * True for what a Provider's session id looks like (Claude Code: a UUID): 1-128 letters, digits,
 * `_` or `-`. Providers match it against the sessions they listed, never make it a path. Anything
 * else a page or a hook sends is refused, not cut, so a local poster can't pin memory either (#6).
 */
export const isSessionId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
