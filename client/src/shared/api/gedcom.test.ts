import { describe, it, expect, vi } from 'vitest';
import { downloadGedcom, exportFilename, exportFailureMessage } from './gedcom';
import { ApiError } from './errors';

describe('exportFilename', () => {
    it('takes the file name from Content-Disposition', () => {
        expect(exportFilename('attachment; filename="legacy-graph-2026-12-12.ged"')).toBe('legacy-graph-2026-12-12.ged');
        expect(exportFilename('attachment; filename=tree.ged')).toBe('tree.ged');
    });

    it('falls back to a default name', () => {
        expect(exportFilename(null)).toBe('legacy-graph.ged');
        expect(exportFilename('attachment')).toBe('legacy-graph.ged');
    });

    it('never returns a path', () => {
        expect(exportFilename('attachment; filename="../../evil.ged"')).toBe('evil.ged');
    });
});

describe('exportFailureMessage', () => {
    it('explains a 503 while the tree loads', () => {
        expect(exportFailureMessage(new ApiError(503, 'Graph is loading', {}))).toBe('The tree is still loading. Try again in a moment.');
    });

    it('has a generic message otherwise', () => {
        expect(exportFailureMessage(new ApiError(500, 'boom', {}))).toBe('Could not export GEDCOM.');
        expect(exportFailureMessage(new Error('network'))).toBe('Could not export GEDCOM.');
    });
});

describe('downloadGedcom', () => {
    it('fetches the export and saves it under the server\'s file name', async () => {
        const fetchFn = vi.fn(async () => new Response('0 HEAD\n0 TRLR', {
            status: 200,
            headers: { 'Content-Disposition': 'attachment; filename="legacy-graph-2026-12-12.ged"' },
        }));
        const save = vi.fn();
        await downloadGedcom({ fetchFn, save });
        expect(fetchFn).toHaveBeenCalledWith('/api/export/gedcom');
        expect(save).toHaveBeenCalledOnce();
        const [blob, filename] = save.mock.calls[0] as unknown as [Blob, string];
        expect(filename).toBe('legacy-graph-2026-12-12.ged');
        expect(await blob.text()).toBe('0 HEAD\n0 TRLR');
    });

    it('throws an ApiError and saves nothing when the export fails', async () => {
        const fetchFn = vi.fn(async () => new Response(JSON.stringify({ error: 'Graph is loading' }), { status: 503 }));
        const save = vi.fn();
        await expect(downloadGedcom({ fetchFn, save })).rejects.toMatchObject({ status: 503 });
        expect(save).not.toHaveBeenCalled();
    });
});
