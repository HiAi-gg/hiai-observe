import { authedFetch, getExportUrl } from "#lib/api.js";

/** Downloads the CSV export of issues or traces for the current project. */
export async function downloadExport(kind: "issues" | "traces"): Promise<void> {
  const res = await authedFetch(getExportUrl(kind));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const objectUrl = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = `${kind}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(objectUrl);
}
