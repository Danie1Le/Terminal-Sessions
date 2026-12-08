const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Local midnight on `time`'s day. */
const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);

/**
 * How long ago `time` was, as a Session list row says it (the mockups' short form): "now", "4 m",
 * "3 h" within 24 hours, then by calendar day, "Yesterday" or "5 d", then the date, with the year
 * only when it isn't this year.
 */
export function age(time: number, now: number): string {
  const since = now - time;
  if (since < MINUTE) return 'now';
  if (since < HOUR) return `${Math.floor(since / MINUTE)} m`;
  if (since < DAY) return `${Math.floor(since / HOUR)} h`;
  // Rounded: a day with a daylight-saving change is 23 or 25 hours long.
  const days = Math.round((midnight(now) - midnight(time)) / DAY);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} d`;
  const date = new Date(time);
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : ` ${date.getFullYear()}`;
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${year}`;
}
