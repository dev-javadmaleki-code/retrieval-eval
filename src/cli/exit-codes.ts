/**
 * CLI exit-code contract (spec G).
 *
 * Every exit code is documented in the README and asserted by integration
 * tests; CI pipelines branch on these values.
 */
export const EXIT_CODES = {
  /** Evaluation ran; all quality gates passed (or no gate was requested). */
  SUCCESS: 0,
  /** Evaluation ran, but a threshold failed or a baseline regressed. */
  QUALITY_REGRESSION: 1,
  /** Invalid input: malformed dataset/trace, bad CLI arguments, missing files. */
  INVALID_INPUT: 2,
  /** Execution failure: I/O errors other than missing inputs, unexpected bugs. */
  EXECUTION_FAILURE: 3,
} as const

export type ExitCode = 0 | 1 | 2 | 3
