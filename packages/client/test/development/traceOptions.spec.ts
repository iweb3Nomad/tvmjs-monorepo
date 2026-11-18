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
      }),
    ).toEqual({
      limit: Number.MAX_SAFE_INTEGER,
      disableMemory: false,
      disableStack: true,
      disableStorage: true,
      timeout: 5000,
    })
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
  ])('rejects malformed runtime options %j', (options) => {
    expect(() => parseTraceOptions(options)).toThrow(InvalidParamsError)
  })
})
