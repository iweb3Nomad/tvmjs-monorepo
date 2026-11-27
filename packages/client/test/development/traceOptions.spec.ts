import { describe, expect, it } from 'vitest'

import { parseTraceOptions } from '../../src/development/debug.ts'
import { InvalidParamsError } from '../../src/provider.ts'

describe('trace options validation', () => {
  it('accepts unlimited capture, explicit limits and boolean flags', () => {
    expect(parseTraceOptions(undefined)).toEqual({ timeout: 5000 })
    expect(parseTraceOptions({})).toEqual({ timeout: 5000 })
    expect(parseTraceOptions({ limit: 0 })).toEqual({ limit: 0, timeout: 5000 })
    expect(
      parseTraceOptions({
        limit: Number.MAX_SAFE_INTEGER,
        disableMemory: false,
        disableStack: true,
        disableStorage: true,
        timeout: '5s',
        tracer: 'diagnostic',
        tracerConfig: {
          includeCalls: false,
          maxCallFrames: 64,
          maxReturnDataBytes: 1024,
        },
      }),
    ).toEqual({
      limit: Number.MAX_SAFE_INTEGER,
      disableMemory: false,
      disableStack: true,
      disableStorage: true,
      timeout: 5000,
      tracer: 'diagnostic',
      tracerConfig: {
        includeCalls: false,
        maxCallFrames: 64,
        maxReturnDataBytes: 1024,
      },
    })
    expect(parseTraceOptions({ tracer: 'structLogger' })).toEqual({
      tracer: 'structLogger',
      timeout: 5000,
    })
  })

  it.each([
    { maxCallFrames: 1, maxReturnDataBytes: 0 },
    { maxCallFrames: 4096, maxReturnDataBytes: 1_048_576 },
  ])('accepts inclusive diagnostic capture limits %j', (tracerConfig) => {
    expect(parseTraceOptions({ tracer: 'diagnostic', tracerConfig }).tracerConfig).toEqual(
      tracerConfig,
    )
  })

  it.each([
    null,
    [],
    true,
    false,
    1,
    'abc',
    { limit: 'abc' },
    { limit: '2' },
    { limit: -1 },
    { limit: 1.5 },
    { limit: NaN },
    { limit: Infinity },
    { limit: Number.MAX_SAFE_INTEGER + 1 },
    { limit: null },
    { limit: true },
    { disableMemory: 'false' },
    { disableMemory: 0 },
    { disableStack: null },
    { disableStorage: [] },
    { timeout: 'invalid' },
    { tracer: 'unknown' },
    { tracer: 123 },
    { tracer: null },
    { tracerConfig: {} },
    { tracer: 'structLogger', tracerConfig: {} },
    { tracer: 'diagnostic', tracerConfig: null },
    { tracer: 'diagnostic', tracerConfig: [] },
    { tracer: 'diagnostic', tracerConfig: { includeCalls: 'true' } },
    { tracer: 'diagnostic', tracerConfig: { maxCallFrames: 0 } },
    { tracer: 'diagnostic', tracerConfig: { maxCallFrames: -1 } },
    { tracer: 'diagnostic', tracerConfig: { maxCallFrames: 1.5 } },
    { tracer: 'diagnostic', tracerConfig: { maxReturnDataBytes: -1 } },
    { tracer: 'diagnostic', tracerConfig: { maxReturnDataBytes: 1.5 } },
  ])('rejects malformed runtime options %j', (options) => {
    expect(() => parseTraceOptions(options)).toThrow(InvalidParamsError)
  })
})
