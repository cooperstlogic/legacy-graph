// API error type shared by every client request helper.

/** A non-2xx API response. `body` is the parsed JSON error, when there was one. */
export class ApiError extends Error {
    readonly status: number;
    readonly code: string | undefined;
    readonly body: unknown;

    constructor(status: number, message: string, body: unknown) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.body = body;
        this.code = body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
            ? body.code
            : undefined;
    }
}

/** Whether a failed write can have been done all the same: no answer came, or one that says only
 *  that something went wrong (5xx), from the server or from something in front of it. Not while
 *  the server is starting, when it does nothing yet. */
export function mayHaveArrived(error: unknown): boolean {
    return !(error instanceof ApiError) || (error.status >= 500 && error.code !== 'HYDRATION_IN_PROGRESS');
}

/** Why a request failed, for a message. A browser's own text for one that met no server
 *  ("Failed to fetch", "Load failed") says little; `fetch` rejects with a TypeError then. */
export function failureReason(error: unknown, fallback: string): string {
    if (error instanceof TypeError) return "Can't reach the server. Check your connection and try again.";
    return error instanceof Error && error.message ? error.message : fallback;
}

/** Throw an ApiError for a failed response (reads its JSON error body if any). */
export async function throwApiError(response: Response): Promise<never> {
    let body: unknown = undefined;
    let errorMessage = response.statusText;
    try {
        body = await response.json();
        if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
            errorMessage = body.error || errorMessage;
        }
    } catch {
        // Ignore JSON parse errors for non-JSON error responses
    }
    throw new ApiError(response.status, errorMessage, body);
}
