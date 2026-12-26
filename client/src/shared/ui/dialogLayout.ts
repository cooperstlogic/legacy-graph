// Where a dialog sits and how it is divided (SPECIFICATION.md §6.2.2 Dialogs), shared by Dialog
// and AlertDialog. Below md it is a sheet; from md up it is centered. Only the classes change
// with the width, never the elements, so turning the phone keeps typed text and scrolling.

/** `full`: a full-height sheet on phones (forms, pickers, editors). `fit`: a sheet at the bottom,
 *  as tall as its text (short confirmations). `top`: anchored to the top (the Command Palette). */
export type DialogSize = 'full' | 'fit' | 'top';

const BASE =
  'bg-background fixed inset-x-0 z-50 flex flex-col gap-4 break-words px-4 shadow-lg outline-none ' +
  // The duration is the open and close animation's: without transition-none it would also delay
  // every change of size, such as making room for the keyboard
  'duration-200 transition-none ' +
  'max-h-[calc(100dvh-var(--keyboard-inset,0px))] ' +
  'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 ' +
  'md:inset-x-auto md:bottom-auto md:top-[calc((100dvh-var(--keyboard-inset,0px))/2)] md:left-1/2 md:h-auto ' +
  'md:max-h-[calc((100dvh-var(--keyboard-inset,0px))*0.9)] md:w-full md:max-w-lg md:translate-x-[-50%] md:translate-y-[-50%] ' +
  'md:rounded-lg md:border md:p-6 md:data-[state=closed]:zoom-out-95 md:data-[state=open]:zoom-in-95';

const SLIDE_UP = 'max-md:data-[state=closed]:slide-out-to-bottom max-md:data-[state=open]:slide-in-from-bottom';

const SIZES: Record<DialogSize, string> = {
  full: `bottom-[var(--keyboard-inset,0px)] h-[calc(100dvh-var(--keyboard-inset,0px))] pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] ${SLIDE_UP}`,
  fit: `bottom-[var(--keyboard-inset,0px)] rounded-t-xl border-t pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] ${SLIDE_UP}`,
  top: 'top-0 rounded-b-xl border-b pt-[env(safe-area-inset-top)] max-md:data-[state=closed]:slide-out-to-top max-md:data-[state=open]:slide-in-from-top',
};

export const dialogContentClass = (size: DialogSize) => `${BASE} ${SIZES[size]}`;

/** Stays in place above the body. In a short confirmation without a body (the footer comes right
 *  after it) it is what scrolls when the screen is too short for its text. */
export const DIALOG_HEADER_CLASS =
  'flex shrink-0 flex-col gap-2 text-left ' +
  'has-[+[data-slot$=dialog-footer]]:min-h-0 has-[+[data-slot$=dialog-footer]]:shrink has-[+[data-slot$=dialog-footer]]:overflow-y-auto';

/** The part that scrolls. It reaches the dialog's edges, so focus rings aren't cut. */
export const DIALOG_BODY_CLASS =
  '-mx-4 -my-1 min-h-0 flex-auto overflow-y-auto overscroll-contain px-4 py-1 md:-mx-6 md:px-6';

/** Always in view: a row of buttons that wraps. */
export const DIALOG_FOOTER_CLASS =
  '-mx-4 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-4 pt-3 md:mx-0 md:border-t-0 md:px-0 md:pt-0';
