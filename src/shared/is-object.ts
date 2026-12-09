/** True for a plain JSON object (not null, not a list): the shape settings files, transcript entries, hook payloads and IPC rects must hold. */
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
