/** True for a plain JSON object (not null, not a list): the shape both settings files must hold. */
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
