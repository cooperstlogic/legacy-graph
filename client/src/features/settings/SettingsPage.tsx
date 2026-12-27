import { useLocation, useNavigate } from '@tanstack/react-router';
import { useSystemStatus, type SystemStatus } from '@/shared/api/hooks';
import { usePermissions } from '@/shared/api/auth';
import { useGedcomExport } from '@/shared/lib/useGedcomExport';
import { useRebuilding } from '@/shared/lib/useForceRebuild';
import { ForceRebuildDialog } from '@/shared/components/ForceRebuildDialog';
import { failureReason, throwApiError } from '@/shared/api/errors';
import { isForbidden } from '@/shared/lib/errorToast';
import { Button } from '@/shared/ui/button';
import { Badge } from '@/shared/ui/badge';
import { Skeleton } from '@/shared/ui/skeleton';
import { Input } from '@/shared/ui/input';
import { RadioGroup, RadioGroupItem } from '@/shared/ui/radio-group';
import { Label } from '@/shared/ui/label';
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from '@/shared/ui/dialog';
import { BatchGeocodePanel } from '@/features/settings/BatchGeocodePanel';
import { AccountPanel } from '@/features/settings/AccountPanel';
import { UsersPanel } from '@/features/settings/UsersPanel';
import { GitStatusPanel } from '@/features/settings/GitStatusPanel';
import { HistoryLogPanel } from '@/features/settings/HistoryLogPanel';
import { SnapshotsPanel } from '@/features/settings/SnapshotsPanel';
import { SettingsSection } from '@/features/settings/SettingsSection';
import { formatDuration, heapUsage } from '@/shared/lib/gitFormat';
import { cn } from '@/shared/lib/cn';
import { useState, useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
    RefreshCw, Loader2, Server, Database, Clock, Activity,
    Sun, Moon, Palette, Upload, Download, AlertTriangle, CheckCircle2,
} from 'lucide-react';
import { useUIStore } from '@/shared/store/uiStore';
import { PageShell } from '@/shared/components/layout/PageShell';

const IMPORT_MODE_DESCRIPTIONS = {
    replace: 'All existing people will be permanently deleted and replaced with records from this file. Git history is preserved, so you can revert if needed.',
    additive: 'People from this file will be added to your existing data. Duplicates are detected by matching first name, last name, and birth year — matched records will be skipped to preserve any hand-crafted edits. Name or date discrepancies may still result in duplicates.',
} as const;

export function SettingsPage() {
    const { data: status, isLoading } = useSystemStatus();
    const { theme, toggleTheme } = useUIStore();
    const navigate = useNavigate();
    const { canEdit, isAdmin, canExport } = usePermissions();
    const { exporting, exportGedcom } = useGedcomExport();

    const rebuilding = useRebuilding();
    const [rebuildConfirmOpen, setRebuildConfirmOpen] = useState(false);

    // /settings#data (the Command Palette's Import GEDCOM): show that section
    const hash = useLocation({ select: (location) => location.hash });
    useEffect(() => {
        if (hash) document.getElementById(hash)?.scrollIntoView({ block: 'start' });
    }, [hash]);

    // Import state
    const queryClient = useQueryClient();
    const [importFile, setImportFile] = useState<File | null>(null);
    const [importing, setImporting] = useState(false);
    const [importConfirmOpen, setImportConfirmOpen] = useState(false);
    const [importProgress, setImportProgress] = useState<{ phase?: string; percent?: number } | null>(null);
    const [importError, setImportError] = useState<string | null>(null);
    // Replace mode is admin-only (it deletes every person file). Derived, so a user who
    // loses admin while the page is open falls back to additive.
    const [chosenImportMode, setImportMode] = useState<'replace' | 'additive'>(isAdmin ? 'replace' : 'additive');
    const importMode = isAdmin ? chosenImportMode : 'additive';
    const [importResult, setImportResult] = useState<{ imported: number; skipped?: number } | null>(null);
    const evtSourceRef = useRef<EventSource | null>(null);

    const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        if (f && f.name.endsWith('.ged')) {
            setImportFile(f);
            setImportError(null);
            setImportResult(null);
        } else {
            setImportError('Please select a valid .ged file');
        }
    }, []);

    const handleImport = useCallback(async () => {
        if (!importFile) return;
        setImportConfirmOpen(false);
        setImporting(true);
        setImportError(null);
        setImportResult(null);

        try {
            const formData = new FormData();
            formData.append('file', importFile);
            formData.append('mode', importMode);

            const response = await fetch('/api/import/gedcom', {
                method: 'POST',
                body: formData,
            });

            if (!response.ok) await throwApiError(response);

            const result = await response.json() as { imported: number; skipped?: number };

            const evtSource = new EventSource('/api/system/hydration/stream');
            evtSourceRef.current = evtSource;

            evtSource.addEventListener('progress', (e) => {
                try {
                    const data = JSON.parse((e as MessageEvent).data) as { phase?: string; percent?: number };
                    setImportProgress({ phase: data.phase, percent: data.percent });
                } catch { /* ignore */ }
            });

            evtSource.addEventListener('complete', () => {
                evtSource.close();
                evtSourceRef.current = null;
                setImporting(false);
                // Nothing loaded before is up to date: people, the graph, the map
                void queryClient.invalidateQueries();
                if (importMode === 'additive') {
                    setImportResult({ imported: result.imported, skipped: result.skipped });
                } else {
                    navigate({ to: '/' });
                }
            });

            evtSource.addEventListener('error', () => {
                evtSource.close();
                evtSourceRef.current = null;
                setImporting(false);
                setImportError('Import completed but hydration stream disconnected.');
            });
        } catch (err) {
            setImporting(false);
            // A 403 already shows the permission toast (AuthGate): don't repeat it inline
            if (!isForbidden(err)) setImportError(failureReason(err, 'Upload failed'));
        }
    }, [importFile, importMode, navigate, queryClient]);

    useEffect(() => {
        return () => { evtSourceRef.current?.close(); };
    }, []);

    return (
        <PageShell title="Settings" maxWidth="reading">
            {/* break-words is inherited: long file names and messages in any section stay inside the page */}
            <div className="p-6 space-y-8 break-words">
                <SettingsSection id="system-status" title="System Status" icon={Activity} first>
                    {isLoading ? (
                        <div className="space-y-3">
                            {Array.from({ length: 4 }).map((_, i) => (
                                <Skeleton key={i} className="h-10 w-full" />
                            ))}
                        </div>
                    ) : (
                        <div className="grid grid-cols-2 gap-4">
                            <StatusCard icon={Server} label="Hydration State" value={status?.hydrationState ?? 'unknown'} />
                            <StatusCard icon={Database} label="Nodes" value={String(status?.nodeCount ?? '—')} />
                            <StatusCard icon={Database} label="Edges" value={String(status?.edgeCount ?? '—')} />
                            <StatusCard icon={Clock} label="Cache Written" value={status?.cacheAge ? new Date(status.cacheAge).toLocaleString() : '—'} />
                        </div>
                    )}
                    {status && <RuntimeStats status={status} />}
                </SettingsSection>

                <GitStatusPanel />
                <HistoryLogPanel />
                <SnapshotsPanel />

                {/* Appearance */}
                <div className="space-y-4 border-t border-border pt-6">
                    <h2 className="text-lg font-semibold flex items-center gap-2">
                        <Palette className="h-5 w-5" /> Appearance
                    </h2>
                    <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-card">
                        <div>
                            <div className="text-sm font-medium">Theme</div>
                            <div className="text-xs text-muted-foreground mt-0.5">{theme === 'dark' ? 'Dark mode' : 'Light mode'}</div>
                        </div>
                        <Button
                            variant="outline"
                            size="icon"
                            onClick={toggleTheme}
                            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                        >
                            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                        </Button>
                    </div>
                </div>

                {/* Account and user management (signed-in instances only) */}
                <AccountPanel />
                <UsersPanel />

                {/* Cache Management */}
                {isAdmin && <div className="space-y-4 border-t border-border pt-6">
                    <h2 className="text-lg font-semibold flex items-center gap-2">
                        <RefreshCw className="h-5 w-5" /> Cache Management
                    </h2>
                    <div className="flex gap-3">
                        <Button variant="outline" disabled={rebuilding} onClick={() => setRebuildConfirmOpen(true)}>
                            {rebuilding ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Rebuilding...</> : <><RefreshCw className="h-4 w-4 mr-2" /> Force Rebuild</>}
                        </Button>
                    </div>
                    <ForceRebuildDialog open={rebuildConfirmOpen} onOpenChange={setRebuildConfirmOpen} />
                </div>}

                {/* Data */}
                <div id="data" className="space-y-6 border-t border-border pt-6 scroll-mt-6">
                    <h2 className="text-lg font-semibold flex items-center gap-2">
                        <Database className="h-5 w-5" /> Data
                    </h2>

                    {/* Import GEDCOM */}
                    {canEdit && <div className="space-y-4">
                        <div>
                            <h3 className="text-sm font-semibold">Import GEDCOM</h3>
                            <p className="text-xs text-muted-foreground mt-0.5">Upload a GEDCOM (.ged) file to populate the graph.</p>
                        </div>

                        <label
                            htmlFor="gedcom-upload"
                            className="flex flex-col items-center justify-center gap-3 p-6 border-2 border-dashed border-border rounded-xl cursor-pointer hover:bg-muted/30 hover:border-muted-foreground/30 transition-colors"
                        >
                            <Upload className="h-8 w-8 text-muted-foreground" />
                            <div className="max-w-full text-center">
                                <p className="text-sm font-medium">{importFile ? importFile.name : 'Click to select a .ged file'}</p>
                                {importFile && (
                                    <p className="text-xs text-muted-foreground mt-1">{(importFile.size / 1024).toFixed(1)} KB</p>
                                )}
                            </div>
                            <Input
                                id="gedcom-upload"
                                type="file"
                                accept=".ged"
                                className="hidden"
                                onChange={handleFileChange}
                            />
                        </label>

                        <div className="space-y-3">
                            <p id="import-mode-label" className="text-sm font-medium">Import mode</p>
                            <RadioGroup
                                value={importMode}
                                onValueChange={(v) => { if (v === 'replace' || v === 'additive') setImportMode(v); }}
                                aria-labelledby="import-mode-label"
                                className="space-y-2 pointer-coarse:space-y-0"
                            >
                                <div className="flex items-center space-x-2 pointer-coarse:min-h-11">
                                    <RadioGroupItem value="replace" id="mode-replace" disabled={!isAdmin} />
                                    <Label htmlFor="mode-replace" className={isAdmin ? 'cursor-pointer' : 'opacity-50'}>
                                        Replace existing people{!isAdmin && ' (admins only)'}
                                    </Label>
                                </div>
                                <div className="flex items-center space-x-2 pointer-coarse:min-h-11">
                                    <RadioGroupItem value="additive" id="mode-additive" />
                                    <Label htmlFor="mode-additive" className="cursor-pointer">Add to existing people</Label>
                                </div>
                            </RadioGroup>
                            <p className="text-xs text-muted-foreground">{IMPORT_MODE_DESCRIPTIONS[importMode]}</p>
                        </div>

                        {importError && (
                            <Badge variant="destructive" className="w-full justify-center py-2">{importError}</Badge>
                        )}

                        {importResult && (
                            <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 p-4">
                                <CheckCircle2 className="h-5 w-5 text-green-500 mt-0.5 shrink-0" />
                                <div className="space-y-1">
                                    <p className="text-sm font-medium">Import complete</p>
                                    <p className="text-xs text-muted-foreground">
                                        {importResult.imported} {importResult.imported === 1 ? 'person' : 'people'} added
                                        {importResult.skipped != null && importResult.skipped > 0
                                            ? `, ${importResult.skipped} duplicate${importResult.skipped === 1 ? '' : 's'} skipped`
                                            : ''}
                                    </p>
                                </div>
                                <Button variant="outline" size="sm" className="ml-auto shrink-0" onClick={() => navigate({ to: '/' })}>
                                    Go to graph
                                </Button>
                            </div>
                        )}

                        {importing && importProgress && (
                            <div className="space-y-2">
                                <div className="flex justify-between text-sm text-muted-foreground">
                                    <span>{importProgress.phase || 'Processing...'}</span>
                                    {importProgress.percent !== undefined && <span>{Math.round(importProgress.percent)}%</span>}
                                </div>
                                <div className="h-2 w-full bg-secondary rounded-full overflow-hidden">
                                    <div
                                        className="h-full bg-primary transition-all duration-300"
                                        style={{ width: `${importProgress.percent || 0}%` }}
                                    />
                                </div>
                            </div>
                        )}

                        <Button
                            disabled={!importFile || importing || !!importResult}
                            onClick={() => setImportConfirmOpen(true)}
                        >
                            {importing ? (
                                <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Importing...</>
                            ) : (
                                <><Upload className="h-4 w-4 mr-2" /> Import File</>
                            )}
                        </Button>
                    </div>}

                    {/* Geocode Locations */}
                    {canEdit && <BatchGeocodePanel />}

                    {/* Export GEDCOM */}
                    {canExport && <div className="space-y-3 border-t border-border/50 pt-4">
                        <div>
                            <h3 className="text-sm font-semibold">Export GEDCOM</h3>
                            <p className="text-xs text-muted-foreground mt-0.5">Download your entire family tree as a standard GEDCOM 5.5.1 file.</p>
                        </div>
                        <Button variant="outline" disabled={exporting} onClick={exportGedcom}>
                            {exporting
                                ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Exporting...</>
                                : <><Download className="h-4 w-4 mr-2" /> Download GEDCOM</>}
                        </Button>
                        <p className="text-xs text-muted-foreground">
                            Includes private people (marked as restricted in the file). Stories and media files are not included.
                        </p>
                    </div>}
                </div>

                {/* Import confirmation dialog */}
                <Dialog open={importConfirmOpen} onOpenChange={setImportConfirmOpen}>
                    <DialogContent size="fit">
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                {importMode === 'replace' && <AlertTriangle className="h-5 w-5 text-amber-500" />}
                                {importMode === 'replace' ? 'Destructive Action' : 'Add to Existing Data'}
                            </DialogTitle>
                            <DialogDescription>{IMPORT_MODE_DESCRIPTIONS[importMode]}</DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button variant="outline" onClick={() => setImportConfirmOpen(false)}>Cancel</Button>
                            <Button
                                variant={importMode === 'replace' ? 'destructive' : 'default'}
                                onClick={handleImport}
                            >
                                {importMode === 'replace' ? 'Yes, Replace All' : 'Yes, Import'}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>
        </PageShell>
    );
}

const HEAP_BAR: Record<'ok' | 'warning' | 'critical', string> = {
    ok: 'bg-primary',
    warning: 'bg-amber-500',
    critical: 'bg-red-500',
};

/** Heap use, last hydration time and cache hit ratio (SPECIFICATION.md §6.12 Section 1). */
function RuntimeStats({ status }: { status: SystemStatus }) {
    const heap = heapUsage(status);
    return (
        <div className="space-y-2">
            {heap && (
                <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground font-medium">Heap</span>
                        <span className={cn(heap.level !== 'ok' && 'text-amber-600 dark:text-amber-400 font-medium')}>
                            {status.heapUsedMB} MB / {status.heapLimitMB} MB
                        </span>
                    </div>
                    <div
                        role="progressbar"
                        aria-label="Heap usage"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={heap.percent}
                        className="h-1.5 w-full overflow-hidden rounded-full bg-secondary"
                    >
                        <div className={cn('h-full transition-all', HEAP_BAR[heap.level])} style={{ width: `${Math.min(100, heap.percent)}%` }} />
                    </div>
                </div>
            )}
            <p className="text-xs text-muted-foreground">
                {status.hydrationDurationMs != null && <>Last hydration: {formatDuration(status.hydrationDurationMs)}</>}
                {status.hydrationDurationMs != null && status.cacheHitRatio != null && ' · '}
                {status.cacheHitRatio != null && <>Cache: {Math.round(status.cacheHitRatio * 100)}% hit</>}
            </p>
        </div>
    );
}

function StatusCard({ icon: Icon, label, value }: { icon: typeof Server; label: string; value: string }) {
    return (
        <div className="flex items-center gap-3 p-3 rounded-lg border border-border bg-card">
            <Icon className="h-5 w-5 text-muted-foreground shrink-0" />
            <div className="min-w-0">
                <div className="text-xs text-muted-foreground font-medium">{label}</div>
                <div className="text-sm font-medium truncate">
                    {value === 'ready' ? (
                        <Badge variant="default" className="bg-emerald-500/10 text-emerald-500 border-emerald-500/20">{value}</Badge>
                    ) : value === 'loading' ? (
                        <Badge variant="default" className="bg-amber-500/10 text-amber-500 border-amber-500/20">{value}</Badge>
                    ) : (
                        value
                    )}
                </div>
            </div>
        </div>
    );
}
