/**
 * The Peek page's one draft hold (`peek.draft`, the Overlay's draftChanged): held while any holder
 * holds it, the thread's composer with unsent text (#62) or the New session form while it is open
 * (#64), so one letting go never drops another's hold. Main hears only changes.
 */
export function createDraftHold(draft: (held: boolean) => void) {
  const holding = new Set<string>();
  let told = false;
  return (holder: string, held: boolean) => {
    if (held) holding.add(holder);
    else holding.delete(holder);
    if (told === holding.size > 0) return;
    told = !told;
    draft(told);
  };
}
