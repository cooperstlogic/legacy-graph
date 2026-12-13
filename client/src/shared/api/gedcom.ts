// GEDCOM export download (SPECIFICATION.md §5.3 GET /api/export/gedcom, §6.8.2)
import { ApiError, throwApiError } from './errors';

const EXPORT_URL = '/api/export/gedcom';
const DEFAULT_FILENAME = 'legacy-graph.ged';
const REVOKE_DELAY_MS = 40_000;

/** The file name from a `Content-Disposition` header, without any directory. */
export function exportFilename(disposition: string | null): string {
    const match = disposition?.match(/filename="([^"]+)"|filename=([^;\s]+)/i);
    const name = (match?.[1] ?? match?.[2] ?? '').split(/[\\/]/).pop();
    return name || DEFAULT_FILENAME;
}

/** Toast text for a failed export. */
export function exportFailureMessage(error: unknown): string {
    if (error instanceof ApiError && error.status === 503) return 'The tree is still loading. Try again in a moment.';
    return 'Could not export GEDCOM.';
}

/** Save a blob as a download in the browser. */
function saveBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Let the browser start the download before the URL goes away: revoking at once can
    // cancel it in Safari and some Firefox versions (FileSaver.js waits 40 s too)
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}

interface DownloadOptions {
    fetchFn?: (url: string) => Promise<Response>;
    save?: (blob: Blob, filename: string) => void;
}

/**
 * Fetch the whole tree as GEDCOM and save it under the server's file name. Fetched rather
 * than linked so a refusal or a 503 is reported (ApiError) instead of saved as the file.
 */
export async function downloadGedcom({ fetchFn = (url) => fetch(url), save = saveBlob }: DownloadOptions = {}): Promise<void> {
    const response = await fetchFn(EXPORT_URL);
    if (!response.ok) await throwApiError(response);
    save(await response.blob(), exportFilename(response.headers.get('Content-Disposition')));
}
