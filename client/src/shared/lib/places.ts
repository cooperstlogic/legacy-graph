import type { Place } from '@/shared/api/people';

/** Whether a place's name already says `part`: it is the whole name ("Singapore"), or comes after a
 *  comma in it ("Boston, Massachusetts, USA"). Not letters that happen to be in it ("US" in Austin). */
function nameSays(name: string, part: string): boolean {
    const [first, ...rest] = name.toLowerCase().split(',').map((s) => s.trim());
    const wanted = part.toLowerCase();
    return first === wanted || rest.some((s) => s.split(/\s+/).some((_, i, words) => words.slice(i).join(' ').startsWith(wanted)));
}

/** Build a human-readable display string from Place components.
 *  Skips admin/country parts that the name already says. */
export function formatPlaceDisplay(place: Place | undefined | null): string {
    if (!place) return '';
    const parts: string[] = [place.name];
    for (const val of [place.admin2Name, place.admin1Name, place.countryCode]) {
        if (val && !nameSays(place.name, val)) {
            parts.push(val);
        }
    }
    return parts.join(', ');
}

/** Format lat/lng as a compact coordinate string, e.g. "38.64°N, 120.53°W".
 *  Returns null if either coordinate is missing. */
export function formatCoordinates(place: Place | undefined | null): string | null {
    if (!place || place.lat == null || place.lng == null) return null;
    const lat = `${Math.abs(place.lat).toFixed(2)}°${place.lat >= 0 ? 'N' : 'S'}`;
    const lng = `${Math.abs(place.lng).toFixed(2)}°${place.lng >= 0 ? 'E' : 'W'}`;
    return `${lat}, ${lng}`;
}

/** What `formatPlaceDisplay` puts after the place's name: "Orange County, New York, US". */
export function placeRegion(place: Place): string {
    return formatPlaceDisplay(place).slice(place.name.length).replace(/^, /, '');
}
