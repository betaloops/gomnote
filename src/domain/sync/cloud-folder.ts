/** Is a folder already synced by another service? Two services syncing the same files make duplicates. */
const SERVICES: [RegExp, string][] = [
  [/\/Library\/Mobile Documents\//i, "iCloud Drive"],
  [/\/iCloud ?Drive\//i, "iCloud Drive"],
  [/\/(?:Library\/CloudStorage\/)?Dropbox(?: ?[(-][^/]*)?\//i, "Dropbox"],
  [/\/(?:Library\/CloudStorage\/)?OneDrive(?: ?-[^/]*)?\//i, "OneDrive"],
  [/\/(?:Library\/CloudStorage\/GoogleDrive[^/]*|Google ?Drive|My Drive)\//i, "Google Drive"],
];

/** The service's name, from the path alone; null = none known. */
export function cloudService(folder: string): string | null {
  const p = `${folder.replace(/\\/g, "/")}/`;
  return SERVICES.find(([re]) => re.test(p))?.[1] ?? null;
}
