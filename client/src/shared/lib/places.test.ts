import { describe, expect, it } from 'vitest';
import type { Place } from '@/shared/api/people';
import { formatPlaceDisplay, placeRegion } from './places';

const place = (name: string, admin2Name?: string, admin1Name?: string, countryCode?: string) => ({ name, admin2Name, admin1Name, countryCode }) as Place;

describe('places as text', () => {
    it('has the country and state also when the name happens to contain their letters', () => {
        expect(formatPlaceDisplay(place('Austin', 'Travis County', 'Texas', 'US'))).toBe('Austin, Travis County, Texas, US');
        expect(placeRegion(place('Austin', 'Travis County', 'Texas', 'US'))).toBe('Travis County, Texas, US');
        expect(placeRegion(place('Columbus', undefined, 'Ohio', 'US'))).toBe('Ohio, US');
        expect(placeRegion(place('Kansas City', 'Wyandotte County', 'Kansas', 'US'))).toBe('Wyandotte County, Kansas, US');
    });
    it("doesn't repeat what the name already says", () => {
        expect(formatPlaceDisplay(place('Singapore', undefined, 'Singapore', 'SG'))).toBe('Singapore, SG');
        expect(formatPlaceDisplay(place('Boston, Massachusetts, USA', undefined, 'Massachusetts', 'US'))).toBe('Boston, Massachusetts, USA');
        expect(formatPlaceDisplay(place('Austin, Texas', undefined, 'Texas', 'US'))).toBe('Austin, Texas, US');
        expect(formatPlaceDisplay(place('Saint-Denis, Île-de-France', undefined, 'Île-de-France', 'FR'))).toBe('Saint-Denis, Île-de-France, FR');
    });
    it('is only the name where nothing else is known', () => {
        expect(formatPlaceDisplay(place('The old mill'))).toBe('The old mill');
        expect(placeRegion(place('The old mill'))).toBe('');
        expect(formatPlaceDisplay(null)).toBe('');
    });
});
