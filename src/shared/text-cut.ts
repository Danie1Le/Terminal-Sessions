/** Whether UTF-16 unit `unit` opens a surrogate pair (the first half of an emoji). */
const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

/** The first `length` UTF-16 units of `value`, backing off one so a surrogate pair (an emoji) is never split. */
export const head = (value: string, length: number) => value.slice(0, isHighSurrogate(value.charCodeAt(length - 1)) && value.length > length ? length - 1 : length);

/** The last `length` UTF-16 units of `value`, taking one fewer so a surrogate pair is never split. */
export function tail(value: string, length: number): string {
  if (length <= 0) return '';
  const start = Math.max(0, value.length - length);
  return value.slice(start > 0 && isHighSurrogate(value.charCodeAt(start - 1)) ? start + 1 : start);
}

/** `value` cut to `max` characters, ending in an ellipsis when cut. */
export const cut = (value: string, max: number) => (value.length > max ? `${head(value, max - 1)}…` : value);
