import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { downloadGedcom, exportFailureMessage } from '@/shared/api/gedcom';
import { toastFailure } from '@/shared/lib/errorToast';

/** Download the tree as GEDCOM, with a toast on failure (Settings and the Command Palette). */
export function useGedcomExport() {
    const [exporting, setExporting] = useState(false);
    const exportGedcom = useCallback(async () => {
        setExporting(true);
        try {
            await downloadGedcom();
            toast.success('GEDCOM exported');
        } catch (error) {
            toastFailure(exportFailureMessage(error), error);
        } finally {
            setExporting(false);
        }
    }, []);
    return { exporting, exportGedcom };
}
