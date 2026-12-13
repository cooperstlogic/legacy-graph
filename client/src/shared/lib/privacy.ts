// What the server shows a guest in place of a private person (SPECIFICATION.md §6.14).
export const PRIVATE_PERSON_ID = 'N_private';
export const PRIVATE_PERSON_NAME = 'Private Individual';

export const isPrivatePlaceholder = (id: string | null | undefined): boolean => id === PRIVATE_PERSON_ID;
