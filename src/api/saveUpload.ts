import * as fs from 'fs';
import { pipeline } from 'stream/promises';
import type { Readable } from 'stream';

/** Fastify answers 413 with it. */
export class UploadTooLargeError extends Error {
    readonly statusCode = 413;
    readonly code = 'FILE_TOO_LARGE';
    constructor() { super('The file is too large'); }
}

/**
 * Write an uploaded file to `destPath`, a new file. An upload that is cut off (the client
 * stopped it, the connection dropped) or too large (413) leaves nothing behind.
 */
export async function saveUpload(file: Readable & { truncated?: boolean }, destPath: string): Promise<void> {
    try {
        await pipeline(file, fs.createWriteStream(destPath));
        // At the size limit (server.ts) the stream just ends, as if the file were complete
        if (file.truncated) throw new UploadTooLargeError();
    } catch (error) {
        await fs.promises.rm(destPath, { force: true });
        throw error;
    }
}
