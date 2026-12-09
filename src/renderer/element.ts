/**
 * A new element with a class (none when blank, so no empty `class=""`) and its text, set as text
 * only: what the pages draw comes from the main process (hook entries, transcript titles), and none
 * of it is ever parsed as markup.
 */
export const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') =>
  Object.assign(document.createElement(tag), className ? { className, textContent: text } : { textContent: text });

/** The page's element with this id, which its HTML always holds. */
export const byId = (id: string) => document.getElementById(id)!;

/** Whether this is macOS: its shortcuts use Cmd where the others use Ctrl. */
export const isMac = navigator.platform.startsWith('Mac');
