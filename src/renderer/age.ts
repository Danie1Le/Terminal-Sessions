const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * How long ago `time` was, as a Session list row says it (the mockups' short form): "now", "4 m",
 * "3 h", "Yesterday", "5 d", then the date, with the year only when it isn't this year.
 */
export function age(time: number, now: number): string {
  const since = now - time;
  if (since < MINUTE) return 'now';
  if (since < HOUR) return `${Math.floor(since / MINUTE)} m`;
  if (since < DAY) return `${Math.floor(since / HOUR)} h`;
  if (since < 2 * DAY) return 'Yesterday';
  if (since < 7 * DAY) return `${Math.floor(since / DAY)} d`;
  const date = new Date(time);
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : ` ${date.getFullYear()}`;
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${year}`;
}
