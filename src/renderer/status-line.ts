/**
 * Fills one of the app's own pages' status lines (local-page.css `.status`): the problem, marked as
 * one, or else the `quiet` text. Text only, never markup.
 */
export function drawStatus(line: HTMLElement, problem: string | null, quiet = ''): void {
  line.dataset.tone = problem ? 'problem' : 'quiet';
  line.textContent = problem ?? quiet;
}
