/**
 * For a dialog's `onInteractOutside`: a click on a toast (its Overwrite button, say) is not a
 * click on the page behind the dialog, so it doesn't close the dialog.
 */
export function ignoreToastInteraction(event: CustomEvent<{ originalEvent: Event }>): void {
    const target = event.detail.originalEvent.target;
    if (target instanceof Element && target.closest('[data-sonner-toaster]')) event.preventDefault();
}
