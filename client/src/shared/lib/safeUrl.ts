/**
 * URL filtering for user-written Markdown (stories, scrapbooks). On a shared
 * instance one editor's content is rendered for every other user, so a URL
 * must not be able to run script (SPECIFICATION.md §7.3, Content Safety).
 */

const SAFE_IMAGE_SCHEMES = new Set(['http', 'https', 'blob']);
// Raster images only: an SVG data URL is a document that can carry script.
const SAFE_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|avif|bmp)[;,]/;

/** Returns `url` if it is safe as an image source, else `''`. */
export function safeImageSrc(url: string): string {
    // Browsers ignore leading whitespace/control characters and tabs/newlines
    // inside a scheme ("java\tscript:"), so the check must too.
    // eslint-disable-next-line no-control-regex
    const normalized = url.replace(/[\u0000- ]/g, '').toLowerCase();
    const scheme = /^([a-z][a-z0-9+.-]*):/.exec(normalized)?.[1];
    if (scheme === undefined) return url; // relative path
    if (SAFE_IMAGE_SCHEMES.has(scheme)) return url;
    if (scheme === 'data' && SAFE_DATA_IMAGE.test(normalized)) return url;
    return '';
}
