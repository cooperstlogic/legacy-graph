import { useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useUpdateAssetMeta, useLinkAsset, useUnlinkAsset } from '@/shared/api/hooks';
import { usePermissions } from '@/shared/api/auth';
import type { AssetListItem } from '@/shared/api/client';
import type { Place } from '@/shared/api/people';
import { assetType } from '@/shared/lib/assets';
import { formatPlaceDisplay, formatCoordinates } from '@/shared/lib/places';
import { PersonChip } from '@/shared/components/PersonChip';
import { PersonSearchCombobox } from '@/shared/components/PersonSearchCombobox';
import { SmartDateInput, dateProblem, goToDateProblem, parseToISO } from '@/shared/components/SmartDateInput';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import {
    ChevronLeft, ChevronRight, X, FileText, ExternalLink,
    Pencil, Check, Trash2, MapPin,
} from 'lucide-react';
import { toast } from 'sonner';
import { toastFailure } from '@/shared/lib/errorToast';
import ReactMarkdown from 'react-markdown';

import { PlaceSearchCombobox } from '@/shared/components/PlaceSearchCombobox';

export interface AssetLightboxProps {
    filename: string;
    /** Ordered list of all navigable filenames */
    allFilenames: string[];
    onClose: () => void;
    onNavigate: (filename: string) => void;
    /** Enriched asset data from /api/assets — provides size, referencedBy, isOrphan */
    assetData?: AssetListItem;
    /** Extra content rendered as an absolute overlay on the left panel (e.g. primary photo bar) */
    overlayContent?: ReactNode;
    /** Called when user clicks the delete button — parent shows the confirmation dialog */
    onDeleteRequest?: (filename: string) => void;
}

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileDisplayName(filename: string, name?: string): string {
    if (name) return name;
    const dot = filename.lastIndexOf('.');
    const base = dot > 0 ? filename.slice(0, dot) : filename;
    return base.replace(/[_-]/g, ' ');
}

export function AssetLightbox({
    filename,
    allFilenames,
    onClose,
    onNavigate,
    assetData,
    overlayContent,
    onDeleteRequest,
}: AssetLightboxProps) {
    const updateMeta = useUpdateAssetMeta();
    const { canEdit } = usePermissions();
    const linkAsset = useLinkAsset();
    const unlinkAsset = useUnlinkAsset();

    const [assetName, setAssetName] = useState(assetData?.metadata.name ?? '');
    const [editingName, setEditingName] = useState(false);
    const [description, setDescription] = useState(assetData?.metadata.description ?? '');
    const [dateVal, setDateVal] = useState(assetData?.metadata.date ?? '');
    const [editingDate, setEditingDate] = useState(false);
    const [editingDesc, setEditingDesc] = useState(false);
    const [locationQuery, setLocationQuery] = useState(formatPlaceDisplay(assetData?.metadata.location) || '');
    const [locationPlace, setLocationPlace] = useState<Place | null>(assetData?.metadata.location ?? null);
    const [editingLocation, setEditingLocation] = useState(false);
    const [textContent, setTextContent] = useState<string | null>(null);

    // Sync editing state when asset or its metadata changes
    useEffect(() => {
        setAssetName(assetData?.metadata.name ?? '');
        setDescription(assetData?.metadata.description ?? '');
        setDateVal(assetData?.metadata.date ?? '');
        setLocationQuery(formatPlaceDisplay(assetData?.metadata.location) || '');
        setLocationPlace(assetData?.metadata.location ?? null);
        setEditingName(false);
        setEditingDate(false);
        setEditingDesc(false);
        setEditingLocation(false);
        setTextContent(null);
    }, [filename, assetData?.metadata.name, assetData?.metadata.description, assetData?.metadata.date, assetData?.metadata.location]);

    const type = assetType(filename);

    // Fetch inline content for text/markdown assets
    useEffect(() => {
        if (type !== 'text' && type !== 'markdown') { setTextContent(null); return; }
        fetch(`/assets/${filename}`)
            .then(r => r.text())
            .then(setTextContent)
            .catch(() => setTextContent('(Failed to load file)'));
    }, [filename, type]);

    // Keyboard navigation (ESC, arrows)
    const currentIdx = allFilenames.indexOf(filename);
    const hasPrev = currentIdx > 0;
    const hasNext = currentIdx < allFilenames.length - 1;

    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
            // A confirmation open over the lightbox gets the keys
            if (e.target instanceof Element && e.target.closest('[data-dialog-size=fit]')) return;
            if (e.key === 'Escape') { onClose(); return; }
            if (e.key === 'ArrowLeft') { e.preventDefault(); if (hasPrev) onNavigate(allFilenames[currentIdx - 1]); }
            if (e.key === 'ArrowRight') { e.preventDefault(); if (hasNext) onNavigate(allFilenames[currentIdx + 1]); }
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, [hasPrev, hasNext, currentIdx, allFilenames, onClose, onNavigate]);

    const ext = filename.split('.').pop()?.toUpperCase() ?? 'FILE';
    const displayName = fileDisplayName(filename, assetData?.metadata.name);

    const saveName = () => {
        const trimmed = assetName.trim();
        updateMeta.mutate(
            { filename, meta: { name: trimmed || undefined } },
            {
                onSuccess: () => { toast.success('Name saved.'); setEditingName(false); },
                onError: (error) => toastFailure('Failed to save name.', error),
            }
        );
    };

    const saveDescription = () => {
        updateMeta.mutate(
            { filename, meta: { description: description.trim() || undefined } },
            {
                onSuccess: () => { toast.success('Description saved.'); setEditingDesc(false); },
                onError: (error) => toastFailure('Failed to save description.', error),
            }
        );
    };

    const saveLocation = () => {
        const place = locationPlace ?? (locationQuery.trim() ? { name: locationQuery.trim() } : undefined);
        updateMeta.mutate(
            { filename, meta: { location: place } },
            {
                onSuccess: () => { toast.success('Location saved.'); setEditingLocation(false); },
                onError: (error) => toastFailure('Failed to save location.', error),
            }
        );
    };

    const saveDate = () => {
        const trimmed = dateVal.trim();
        const iso = parseToISO(trimmed);
        // Block save when user typed something we can't parse
        if (trimmed && !iso) return;
        updateMeta.mutate(
            { filename, meta: { date: iso ?? undefined } },
            {
                onSuccess: () => { toast.success('Date saved.'); setEditingDate(false); },
                onError: (error) => toastFailure('Failed to save date.', error),
            }
        );
    };

    return (
        <div
            className="fixed inset-x-0 top-0 h-[calc(100dvh-var(--keyboard-inset,0px))] bg-black/80 z-50 flex items-center justify-center md:p-4"
            onClick={onClose}
        >
            <div
                className="bg-background flex h-full w-full flex-col overflow-clip pt-[env(safe-area-inset-top)] shadow-2xl md:h-[calc((100dvh-var(--keyboard-inset,0px))*0.9)] md:max-w-5xl md:flex-row md:rounded-xl md:pt-0"
                onClick={(e) => e.stopPropagation()}
            >
                {/* The asset: above the metadata on phones, left of it from md up (SPECIFICATION.md §6.10) */}
                <div data-testid="lightbox-asset" className="relative flex min-h-0 min-w-0 h-[45%] shrink-0 items-center justify-center bg-black/90 md:h-auto md:shrink md:flex-1">
                    {type === 'pdf' ? (
                        <iframe
                            src={`/assets/${filename}`}
                            title={displayName}
                            className="absolute inset-0 w-full h-full"
                        />
                    ) : type === 'text' ? (
                        <div className="w-full h-full overflow-auto p-6 text-white/90" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-between mb-4">
                                <span className="text-sm font-medium">{displayName}</span>
                                <a
                                    href={`/assets/${filename}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-1 text-xs text-white/60 hover:text-white"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    <ExternalLink className="h-3 w-3" /> Open
                                </a>
                            </div>
                            <pre className="text-sm whitespace-pre-wrap font-mono leading-relaxed text-white/80">
                                {textContent ?? 'Loading…'}
                            </pre>
                        </div>
                    ) : type === 'markdown' ? (
                        <div className="w-full h-full overflow-auto p-6 bg-background" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-between mb-4">
                                <span className="text-sm font-medium">{displayName}</span>
                                <a
                                    href={`/assets/${filename}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    <ExternalLink className="h-3 w-3" /> Open
                                </a>
                            </div>
                            {textContent == null
                                ? <p className="text-sm text-muted-foreground">Loading…</p>
                                : <div className="prose prose-sm dark:prose-invert max-w-none">
                                    <ReactMarkdown>{textContent}</ReactMarkdown>
                                </div>
                            }
                        </div>
                    ) : type === 'image' ? (
                        <img
                            src={`/assets/${filename}`}
                            alt={displayName}
                            className="max-w-full max-h-full object-contain"
                        />
                    ) : (
                        <div className="flex max-w-full flex-col items-center gap-4 text-white p-8">
                            <FileText className="h-24 w-24 opacity-40" />
                            <p className="max-w-full text-center text-sm opacity-70 wrap-anywhere">{displayName}</p>
                            <a
                                href={`/assets/${filename}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1.5 text-xs text-white/70 hover:text-white underline"
                            >
                                <ExternalLink className="h-3.5 w-3.5" /> Open file
                            </a>
                        </div>
                    )}

                    {/* Caller-provided overlay (e.g. primary photo bar on person page) */}
                    {overlayContent}

                    {/* Prev / Next arrows */}
                    {hasPrev && (
                        <button
                            type="button"
                            className="absolute left-3 p-2 rounded-full bg-black/40 hover:bg-black/60 text-white transition-colors"
                            onClick={(e) => { e.stopPropagation(); onNavigate(allFilenames[currentIdx - 1]); }}
                            aria-label="Previous asset"
                        >
                            <ChevronLeft className="h-5 w-5" />
                        </button>
                    )}
                    {hasNext && (
                        <button
                            type="button"
                            className="absolute right-3 p-2 rounded-full bg-black/40 hover:bg-black/60 text-white transition-colors"
                            onClick={(e) => { e.stopPropagation(); onNavigate(allFilenames[currentIdx + 1]); }}
                            aria-label="Next asset"
                        >
                            <ChevronRight className="h-5 w-5" />
                        </button>
                    )}

                    {/* Counter */}
                    {allFilenames.length > 1 && (
                        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 text-xs text-white/60 bg-black/40 rounded-full px-2 py-0.5">
                            {currentIdx + 1} / {allFilenames.length}
                        </div>
                    )}
                </div>

                {/* Metadata: its middle part scrolls, the close button and Delete stay */}
                <div data-testid="lightbox-details" className="flex min-h-0 flex-1 flex-col border-border pb-[env(safe-area-inset-bottom)] md:w-72 md:flex-none md:border-l md:pb-0">
                    {/* Header */}
                    <div className="flex shrink-0 items-center justify-between p-3 border-b border-border">
                        <div className="flex items-center gap-2 min-w-0">
                            <Badge variant="outline" className="text-[10px] shrink-0">{ext}</Badge>
                            {assetData?.size !== undefined && (
                                <span className="text-xs text-muted-foreground truncate">{formatSize(assetData.size)}</span>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close"
                            className="p-1 rounded hover:bg-muted text-muted-foreground shrink-0"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>

                    <div data-dropdown-scroller className="min-h-0 flex-1 p-3 space-y-4 overflow-y-auto overscroll-contain">
                        {/* Name */}
                        <div>
                            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Name</p>
                            {editingName ? (
                                <div className="flex gap-1">
                                    <Input
                                        value={assetName}
                                        onChange={(e) => setAssetName(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') saveName();
                                            if (e.key === 'Escape') setEditingName(false);
                                        }}
                                        placeholder={fileDisplayName(filename)}
                                        className="flex-1 md:h-7 md:text-xs"
                                        autoFocus
                                    />
                                    <button type="button" onClick={saveName}
                                        className="p-1 rounded hover:bg-muted text-muted-foreground">
                                        <Check className="h-3.5 w-3.5" />
                                    </button>
                                    <button type="button" onClick={() => setEditingName(false)}
                                        className="p-1 rounded hover:bg-muted text-muted-foreground">
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            ) : (
                                <button type="button" disabled={!canEdit} onClick={() => setEditingName(true)}
                                    className="group w-full flex items-center gap-1 text-left">
                                    <span className="text-sm font-medium flex-1 truncate">{displayName}</span>
                                    {canEdit && <Pencil className="h-3 w-3 text-muted-foreground reveal-on-hover shrink-0" />}
                                </button>
                            )}
                            <p className="text-[9px] text-muted-foreground font-mono mt-0.5 break-all">{filename}</p>
                        </div>

                        {/* Date */}
                        <div>
                            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Date</p>
                            {editingDate ? (
                                <div className="space-y-1">
                                    <SmartDateInput
                                        value={dateVal}
                                        onChange={(val) => setDateVal(val)}
                                        placeholder="e.g. Jun 1950"
                                        problem={dateProblem(dateVal)}
                                        className="md:h-7 md:text-xs"
                                        autoFocus
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') saveDate();
                                            if (e.key === 'Escape') { setDateVal(assetData?.metadata.date ?? ''); setEditingDate(false); }
                                        }}
                                    />
                                    <div className="flex gap-1">
                                        <Button
                                            size="sm"
                                            className="h-6 text-xs px-2"
                                            onClick={(e) => { if (dateProblem(dateVal)) goToDateProblem(e.currentTarget); else saveDate(); }}
                                            aria-disabled={!!dateProblem(dateVal)}
                                        >
                                            Save
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-6 text-xs px-2"
                                            onClick={() => { setDateVal(assetData?.metadata.date ?? ''); setEditingDate(false); }}
                                        >
                                            Cancel
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                <button type="button" disabled={!canEdit} onClick={() => setEditingDate(true)}
                                    className="group w-full flex items-center gap-1 text-left">
                                    <span className="text-xs flex-1 truncate">
                                        {dateVal || <span className="text-muted-foreground italic">Add date…</span>}
                                    </span>
                                    {canEdit && <Pencil className="h-3 w-3 text-muted-foreground reveal-on-hover shrink-0" />}
                                </button>
                            )}
                        </div>

                        {/* Location */}
                        <div>
                            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Location</p>
                            {editingLocation ? (
                                <div className="space-y-1">
                                    <PlaceSearchCombobox
                                        value={locationQuery}
                                        onChange={(q) => { setLocationQuery(q); setLocationPlace(null); }}
                                        onSelect={(p) => setLocationPlace(p)}
                                        initialPlace={locationPlace}
                                        inputClassName="md:h-7 md:text-xs"
                                        size="sm"
                                        autoFocus
                                    />
                                    <div className="flex gap-1">
                                        <Button size="sm" className="h-6 text-xs px-2" onClick={saveLocation}>Save</Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-6 text-xs px-2"
                                            onClick={() => {
                                                setLocationQuery(formatPlaceDisplay(assetData?.metadata.location) || '');
                                                setLocationPlace(assetData?.metadata.location ?? null);
                                                setEditingLocation(false);
                                            }}
                                        >
                                            Cancel
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                <button type="button" disabled={!canEdit} onClick={() => setEditingLocation(true)}
                                    className="group w-full flex items-start gap-1 text-left">
                                    <MapPin className="h-3 w-3 text-muted-foreground mt-0.5 shrink-0 opacity-60" />
                                    <div className="flex-1 min-w-0">
                                        <span className="text-xs truncate block">
                                            {formatPlaceDisplay(locationPlace) || locationQuery || <span className="text-muted-foreground italic">Add location…</span>}
                                        </span>
                                        {!!formatCoordinates(locationPlace) && (
                                            <span className="text-[9px] text-green-600 dark:text-green-400">
                                                {formatCoordinates(locationPlace)}
                                            </span>
                                        )}
                                    </div>
                                    {canEdit && <Pencil className="h-3 w-3 text-muted-foreground reveal-on-hover shrink-0 mt-0.5" />}
                                </button>
                            )}
                        </div>

                        {/* Description */}
                        <div>
                            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Description</p>
                            {editingDesc ? (
                                <div className="space-y-1">
                                    <textarea
                                        value={description}
                                        onChange={(e) => setDescription(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveDescription(); }
                                            if (e.key === 'Escape') setEditingDesc(false);
                                        }}
                                        className="w-full text-base md:text-xs rounded-md border border-input bg-background px-2 py-1.5 resize-none focus:outline-none focus:ring-1 focus:ring-ring"
                                        rows={3}
                                        autoFocus
                                    />
                                    <div className="flex gap-1">
                                        <Button size="sm" className="h-6 text-xs px-2" onClick={saveDescription}>Save</Button>
                                        <Button size="sm" variant="outline" className="h-6 text-xs px-2" onClick={() => setEditingDesc(false)}>Cancel</Button>
                                    </div>
                                </div>
                            ) : (
                                <button type="button" disabled={!canEdit} onClick={() => setEditingDesc(true)}
                                    className="w-full text-left text-xs text-muted-foreground hover:text-foreground transition-colors wrap-anywhere">
                                    {description || <span className="italic opacity-50">Add description…</span>}
                                </button>
                            )}
                        </div>

                        {/* People */}
                        {assetData && (
                            <div>
                                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">People</p>
                                <div className="space-y-1 mb-2">
                                    {assetData.referencedBy.people.length === 0 ? (
                                        <p className="text-xs text-muted-foreground italic">No people linked</p>
                                    ) : (
                                        assetData.referencedBy.people.map((pid) => (
                                            <div key={pid} className="flex items-center gap-1.5">
                                                <PersonChip id={pid} className="flex-1 text-xs" />
                                                {canEdit && <button
                                                    type="button"
                                                    title="Remove link"
                                                    onClick={() => unlinkAsset.mutate(
                                                        { personId: pid, filename },
                                                        { onSuccess: () => toast.success('Person unlinked.'), onError: (error) => toastFailure('Failed to unlink.', error) }
                                                    )}
                                                    className="p-0.5 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors shrink-0"
                                                >
                                                    <X className="h-3 w-3" />
                                                </button>}
                                            </div>
                                        ))
                                    )}
                                </div>
                                {canEdit && <PersonSearchCombobox
                                    onSelect={(pid) => linkAsset.mutate(
                                        { personId: pid, filename },
                                        { onSuccess: () => toast.success('Person linked.'), onError: (error) => toastFailure('Failed to link.', error) }
                                    )}
                                    excludeIds={assetData.referencedBy.people}
                                    placeholder="Link a person…"
                                    className="w-full"
                                />}
                            </div>
                        )}

                        {/* Stories */}
                        {assetData && assetData.referencedBy.stories.length > 0 && (
                            <div>
                                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">Stories</p>
                                <div className="space-y-1">
                                    {assetData.referencedBy.stories.map((s) => (
                                        <Link key={s.id} to="/stories/$id" params={{ id: s.id }}
                                            className="flex items-center gap-1 text-xs text-primary hover:underline"
                                            onClick={onClose}>
                                            <ExternalLink className="h-3 w-3 shrink-0" />
                                            {s.title}
                                        </Link>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Footer: delete */}
                    {onDeleteRequest && (
                        <div className="shrink-0 p-3 border-t border-border space-y-2">
                            {assetData?.isOrphan && (
                                <Badge variant="destructive" className="text-xs w-full justify-center">Unlinked — not attached to anyone</Badge>
                            )}
                            <Button
                                variant="destructive"
                                size="sm"
                                className="w-full h-7 text-xs"
                                onClick={() => { onDeleteRequest(filename); }}
                            >
                                <Trash2 className="h-3.5 w-3.5 mr-1" />
                                {assetData?.isOrphan ? 'Delete asset' : 'Delete asset…'}
                            </Button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
