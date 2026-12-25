import * as fs from 'fs';
import { pipeline } from 'stream/promises';
import type { Readable } from 'stream';

/**
 * Write an uploaded file to `destPath`, a new file. An upload that is cut off (the client
 * stopped it, the connection dropped, it is too large) leaves nothing behind.
 */
export async function saveUpload(file: Readable, destPath: string): Promise<void> {
    try {
        await pipeline(file, fs.createWriteStream(destPath));
    } catch (error) {
        await fs.promises.rm(destPath, { force: true });
        throw error;
    }
}
