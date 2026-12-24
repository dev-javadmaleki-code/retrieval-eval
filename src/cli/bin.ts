#!/usr/bin/env node
/**
 * Executable entry point for the `retrieval-eval` bin (see package.json).
 *
 * This shim contains no logic: it wires process stdio into `runCli` and maps
 * its returned exit code to `process.exit`. Everything testable lives in
 * `cli.ts`; this file is exercised by the post-build smoke checks instead of
 * in-process tests (see docs/TESTING.md).
 */
import { runCli } from './cli.js'

const io = {
  stdout: (line: string) => {
    process.stdout.write(`${line}\n`)
  },
  stderr: (line: string) => {
    process.stderr.write(`${line}\n`)
  },
}

runCli(process.argv.slice(2), io).then(
  (code) => {
    process.exit(code)
  },
  (error) => {
    io.stderr(
      `execution failure: unexpected error: ${error instanceof Error ? error.message : String(error)}`
    )
    process.exit(3)
  }
)
