/**
 * Reliable client-side file download.
 *
 * The naive `a.click(); URL.revokeObjectURL(url)` fails in several browsers
 * (Chrome/Edge/Windows in particular) because revoking the blob URL
 * immediately after the click cancels the download before the browser has
 * started it. This helper:
 *  - appends the anchor to the document (synthetic clicks on detached nodes
 *    are also flaky),
 *  - clicks it,
 *  - removes it from the DOM,
 *  - and defers `revokeObjectURL` until after the download has begun.
 */

export function downloadBlob(filename: string, data: string, mime: string): void {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  // Anchor must be in the DOM for the click to register across browsers.
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Give the browser time to start the download before releasing the object URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download an arbitrary string as UTF-8 JSON. */
export function downloadJson(filename: string, value: unknown): void {
  downloadBlob(filename, JSON.stringify(value, null, 2), 'application/json');
}

/** Download CSV text. */
export function downloadCsv(filename: string, csv: string): void {
  downloadBlob(filename, csv, 'text/csv');
}
