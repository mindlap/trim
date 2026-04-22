// Shared constants.

// PHONE_REGEX: too permissive — accepts strings made only of whitespace/parens.
// Intentionally broken; benchmark prompt 2 tightens it.
export const PHONE_REGEX = /^[\d\s()+\-]+$/;

export const MAX_USERNAME_LEN = 32;
export const DEFAULT_PAGE_SIZE = 25;
