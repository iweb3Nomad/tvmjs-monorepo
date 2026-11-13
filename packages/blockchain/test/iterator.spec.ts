import { createBlock } from '@tvmjs/block'
import { bytesToHex, equalsBytes } from '@tvmjs/util'
import { assert, describe, expect, it } from 'vitest'

import { createBlockchain } from '../src/index.ts'

import { createTestDB, generateBlockchain, generateConsecutiveBlock } from './util.ts'

import type { Block } from '@tvmjs/block'

describe('blockchain test', () => {
  it('should iterate through 24 blocks without reorg', async () => {
    const { blockchain, blocks, error } = await generateBlockchain(25)
    assert.strictEqual(error, null, 'no error')
    let i = 0
    let reorged = 0
    const iterated = await blockchain.iterator('test', (block: Block, reorg: boolean) => {
      if (reorg) reorged++
      if (equalsBytes(block.hash(), blocks[i + 1].hash()) === true) {
        i++
      }
    })
    assert.strictEqual(iterated, 24)
    assert.strictEqual(i, 24)
    assert.strictEqual(reorged, 0)
  })

  it('should iterate through a longer TRON fork after reorg', async () => {
    const { blockchain, error } = await generateBlockchain(25)
    assert.strictEqual(error, null, 'no error')
    let reorged = 0
    const reorgedBlocks: Block[] = []
    let servedReorged = 0

    const iterated = await blockchain.iterator(
      'test',
      async (block: Block, reorg: boolean) => {
        if (reorg) reorged++
        if (reorged === 0) {
          if (block.header.number === BigInt(10)) {
            // let rewrite the chain from this block onwards to cause a reorg, but first
            // we need to get the parent of this block to build a new chain onwards
            let reorgParent = await blockchain.getBlock(4)
            // Generate and add blocks from block 5 till block num 25 to reorg the chain
            for (let j = 5; j < 26; j++) {
              const reorgedBlock = generateConsecutiveBlock(reorgParent, 1, BigInt(8000001))
              reorgedBlocks.push(reorgedBlock)
              reorgParent = reorgedBlock
            }
            // we can do putBlocks even though it also acquire lock because we started this
            // with releaseLockOnCallback=true, so in this callback there are no pending locks
            await blockchain.putBlocks(reorgedBlocks)
          }
        } else {
          if (equalsBytes(block.hash(), reorgedBlocks[Number(block.header.number) - 5].hash())) {
            servedReorged++
          }
        }
      },
      undefined,
      true,
    )
    assert.strictEqual(reorged, 1, 'should have reorged once')
    assert.strictEqual(
      servedReorged,
      reorgedBlocks.length,
      'should have served all 21 reorged blocks with head resetting',
    )
    assert.strictEqual(iterated, 31, 'should have iterated 10 + 21 blocks in total')
  })

  it('should iterate through maxBlocks blocks if maxBlocks parameter is provided', async () => {
    const { blockchain, blocks, error } = await generateBlockchain(25)
    assert.strictEqual(error, null, 'no error')
    let i = 0
    const iterated = await blockchain.iterator(
      'test',
      (block: Block) => {
        if (equalsBytes(block.hash(), blocks[i + 1].hash())) {
          i++
        }
      },
      5,
    )
    assert.strictEqual(iterated, 5)
    assert.strictEqual(i, 5)
  })

  it('should iterate through 0 blocks in case 0 maxBlocks parameter is provided', async () => {
    const { blockchain, blocks, error } = await generateBlockchain(25)
    assert.strictEqual(error, null, 'no error')
    let i = 0
    const iterated = await blockchain
      .iterator(
        'test',
        (block: Block) => {
          if (equalsBytes(block.hash(), blocks[i + 1].hash())) {
            i++
          }
        },
        0,
      )
      .catch(() => {
        assert.fail('Promise cannot throw when running 0 blocks')
      })
    assert.strictEqual(iterated, 0)
    assert.strictEqual(i, 0)
  })

  it('should throw on a negative maxBlocks parameter in iterator', async () => {
    const { blockchain } = await generateBlockchain(25)
    let calls = 0
    await expect(
      blockchain.iterator(
        'test',
        () => {
          calls++
        },
        -1,
      ),
    ).rejects.toThrow()
    assert.strictEqual(calls, 0)
  })

  it('should test setIteratorHead method', async () => {
    const { blockchain, blocks, error } = await generateBlockchain(25)
    assert.strictEqual(error, null, 'no error')

    const headBlockIndex = 5

    const headHash = blocks[headBlockIndex].hash()
    await blockchain.setIteratorHead('myHead', headHash)
    const currentHeadBlock = await blockchain.getIteratorHead('myHead')

    assert.deepEqual(headHash, currentHeadBlock.hash(), 'head hash equals the provided head hash')

    let i = 0
    // check that iterator starts from this head block
    await blockchain.iterator(
      'myHead',
      (block: Block) => {
        if (equalsBytes(block.hash(), blocks[headBlockIndex + 1].hash())) {
          i++
        }
      },
      5,
    )

    assert.strictEqual(i, 1)
  })

  it('should catch iterator func error', async () => {
    const { blockchain } = await generateBlockchain(25)
    await expect(
      blockchain.iterator('error', () => {
        throw new Error('iterator func error')
      }),
    ).rejects.toThrow('iterator func error')
    assert.strictEqual((await blockchain.getIteratorHead('error')).header.number, 0n)
  })

  it('should not call iterator function in an empty blockchain', async () => {
    const blockchain = await createBlockchain({
      genesisBlock: createBlock(),
      validateBlocks: true,
      validateConsensus: false,
    })

    const numIterated = await blockchain.iterator('test', () => {
      assert.fail('should not call iterator function')
    })
    assert.strictEqual(numIterated, 0, 'should finish iterating')
  })

  it('should get heads', async () => {
    const [db, genesis] = await createTestDB()
    const blockchain = await createBlockchain({ db, genesisBlock: genesis })
    const head = await blockchain.getIteratorHead()

    if (typeof genesis !== 'undefined') {
      assert.deepEqual(head.hash(), genesis.hash(), 'should get head')
      assert.strictEqual(
        bytesToHex((blockchain as any)._heads['head0']),
        '0xabcd',
        'should get state root heads',
      )
    } else {
      assert.fail()
    }
  })

  it('should not deadlock when deleting block in iterator callback and not advance cursor to deleted block', async () => {
    const { blockchain, blocks, error } = await generateBlockchain(10)
    assert.strictEqual(error, null, 'no error')

    let deleted = false
    await blockchain.iterator('test-del', async (block: Block) => {
      if (block.header.number === 5n) {
        await blockchain.delBlock(block.hash())
        deleted = true
      }
    })

    assert.isTrue(deleted, 'should have executed delBlock in callback without deadlocking')
    // Head should remain at block 4 (parent of deleted block 5), not pointing to deleted block 5
    const head = await blockchain.getIteratorHead('test-del')
    assert.strictEqual(head.header.number, 4n, 'iterator head must not advance to deleted block 5')
    assert.deepEqual(head.hash(), blocks[4].hash(), 'iterator head must match block 4')
  })

  it('should preserve mutual exclusion for concurrent external writes during iteration', async () => {
    const { blockchain, error } = await generateBlockchain(5)
    assert.strictEqual(error, null, 'no error')

    let inCallback = false
    let externalWriteStarted = false
    let externalWriteFinished = false

    // An external caller spawned outside the iterator's async context
    const externalTask = (async () => {
      while (!inCallback) {
        await new Promise((r) => setTimeout(r, 5))
      }
      externalWriteStarted = true
      await blockchain.resetCanonicalHead(1n)
      externalWriteFinished = true
    })()

    await blockchain.iterator('test-lock', async (block: Block) => {
      if (block.header.number === 2n) {
        inCallback = true
        // Wait while in callback; externalTask is attempting to acquire the lock
        await new Promise((r) => setTimeout(r, 40))
        assert.isTrue(
          externalWriteStarted,
          'external write should have started while iterator holds lock',
        )
        assert.isFalse(
          externalWriteFinished,
          'external write must be blocked by the lock while iterator is running',
        )
      }
    })

    await externalTask
    assert.isTrue(externalWriteFinished, 'external write completes after iterator releases lock')
  })
})
