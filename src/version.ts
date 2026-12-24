/**
 * Single source of truth for the package version.
 *
 * The CLI and reports embed this constant so that generated reports record the
 * tool version that produced them. Kept in a dedicated module (rather than
 * reading package.json at runtime) so the compiled `dist/` output has no
 * dependency on the package layout.
 */
export const VERSION = '0.1.0'
