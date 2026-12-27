/** Where the map was left, for coming back to it (SPECIFICATION.md §6.11 Fly-to). For the
 *  session only: a reload, like a shared link, shows the whole scope. */
export interface MapCamera { scopeKey: string; center: [number, number]; zoom: number }

let camera: MapCamera | null = null;

export const savedMapCamera = () => camera;
export const saveMapCamera = (next: MapCamera) => { camera = next; };
/** The next visit shows its whole scope (View on map). */
export const forgetMapCamera = () => { camera = null; };
