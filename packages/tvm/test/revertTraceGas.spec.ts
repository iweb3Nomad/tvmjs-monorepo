import { hexToBytes } from '@tvmjs/util'
import { assert, describe, it } from 'vitest'

import { createTVM } from '../src/index.ts'
import { Memory } from '../src/memory.ts'

describe('REVERT trace gas and memory expansion safety', () => {
  it('should NOT expand memory or call extend() on REVERT with insufficient gas', async () => {
    let extendCalls = 0
    let readCalls = 0

    const origExtend = Memory.prototype.extend
    Memory.prototype.extend = function (offset: number, size: number) {
      extendCalls++
      return origExtend.call(this, offset, size)
    }

    const origRead = Memory.prototype.read
    Memory.prototype.read = function (offset: number, size: number, avoidCopy?: boolean) {
      readCalls++
      return origRead.call(this, offset, size, avoidCopy)
    }

    try {
      const tvm = await createTVM()
      // PUSH4 0x04000000 (64MB)
      // PUSH1 0x00
      // REVERT
      const code = new Uint8Array([0x63, 0x04, 0x00, 0x00, 0x00, 0x60, 0x00, 0xfd])
      let stepHookExecuted = false

      tvm.events.on('step', (step) => {
        if (step.opcode.name === 'REVERT') {
          stepHookExecuted = true
          assert.isUndefined(step.error, 'error should be undefined when gas is insufficient')
        }
      })

      const res = await tvm.runCode({
        code,
        gasLimit: 30000n,
      })

      assert.isTrue(stepHookExecuted, 'step hook should have run for REVERT opcode')
      assert.strictEqual(res.exceptionError?.error, 'out of gas')
      assert.strictEqual(readCalls, 0, 'Memory.read should not be called')
      assert.strictEqual(extendCalls, 0, 'Memory.extend should not be called')
    } finally {
      Memory.prototype.extend = origExtend
      Memory.prototype.read = origRead
    }
  })

  it('should provide error data in step hook when gas is sufficient', async () => {
    const tvm = await createTVM()
    // PUSH1 0x20 PUSH1 0x00 MSTORE PUSH1 0x04 PUSH1 0x00 REVERT
    const code = hexToBytes('0x602060005260046000fd')
    let traceError: Uint8Array | undefined

    tvm.events.on('step', (step) => {
      if (step.opcode.name === 'REVERT') {
        traceError = step.error
      }
    })

    const res = await tvm.runCode({
      code,
      gasLimit: 100000n,
    })

    assert.isDefined(traceError, 'trace error should be defined')
    assert.strictEqual(traceError?.length, 4, 'trace error length should be 4')
    assert.strictEqual(res.returnValue?.length, 4, 'returnValue length should be 4')
  })

  it('Memory.prototype.peek should safely read without extending _store', () => {
    const memory = new Memory()
    const initialStoreLength = memory._store.length

    // Write 4 bytes at offset 0
    memory.write(0, 4, new Uint8Array([1, 2, 3, 4]))

    // Peek within allocated memory
    const peek1 = memory.peek(0, 4)
    assert.deepEqual(peek1, new Uint8Array([1, 2, 3, 4]))
    assert.strictEqual(memory._store.length, initialStoreLength)

    // Peek partially beyond store length
    const peekBeyond = memory.peek(0, initialStoreLength + 100)
    assert.strictEqual(peekBeyond.length, initialStoreLength + 100)
    assert.strictEqual(peekBeyond[0], 1)
    assert.strictEqual(peekBeyond[10], 0)
    assert.strictEqual(memory._store.length, initialStoreLength, '_store should not be mutated')

    // Peek completely beyond store length
    const peekFar = memory.peek(initialStoreLength + 1000, 50)
    assert.strictEqual(peekFar.length, 50)
    assert.isTrue(peekFar.every((b) => b === 0))
    assert.strictEqual(memory._store.length, initialStoreLength, '_store should not be mutated')
  })
})
