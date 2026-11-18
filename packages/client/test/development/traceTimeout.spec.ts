import { describe, expect, it } from 'vitest'

import { parseTraceTimeout } from '../../src/development/traceTimeout.ts'
import { InvalidParamsError } from '../../src/provider.ts'

describe('trace timeout parsing', () => {
  it.each([
    [undefined, 5000],
    [5, 5],
    [0.5, 0.5],
    ['0.1ms', 0.1],
    ['5', 5],
    ['5ms', 5],
    ['5s', 5000],
    ['1.5s', 1500],
    ['2m', 120000],
    ['2h', 7200000],
    [' 24 H ', 86400000],
  ])('parses %s into %s milliseconds', (input, expected) => {
    expect(parseTraceTimeout(input)).toBe(expected)
  })

  it.each([
    'invalid',
    '-1s',
    '1d',
    '1e3s',
    '1s extra',
    '',
    '0s',
    '9'.repeat(309) + 's',
    '9'.repeat(308) + 'h',
    '25h',
    Infinity,
    NaN,
    -1,
    0,
    86400001,
    null,
    true,
    false,
    [],
    {},
    '   ',
  ])('rejects invalid or unbounded duration %s', (input) => {
    expect(() => parseTraceTimeout(input)).toThrow(InvalidParamsError)
  })

  it('does not echo oversized invalid inputs in errors', () => {
    try {
      parseTraceTimeout('x'.repeat(100000))
      expect.fail('invalid timeout must throw')
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidParamsError)
      expect((error as Error).message.length).toBeLessThan(100)
    }
  })
})
