/** The last folder of a Windows or POSIX path, or null when there is none worth showing (a drive root like `C:\`). */
export function folderName(path: string): string | null {
  const folder = path.split(/[\\/]/).filter(Boolean).at(-1);
  return folder && !folder.endsWith(':') ? folder : null;
}
