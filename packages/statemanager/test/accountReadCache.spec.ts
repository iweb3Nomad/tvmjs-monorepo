import { MerklePatriciaTrie } from '@tvmjs/mpt'
import { Account, Address } from '@tvmjs/util'
import { assert, describe, it } from 'vitest'

import { AccountCache, CacheType, Caches, MerkleStateManager } from '../src/index.ts'

const address = new Address(new Uint8Array(20).fill(1))

describe.each([CacheType.LRU, CacheType.ORDERED_MAP])('read-only account cache (%s)', (type) => {
  it('does not schedule writes for reads from an incomplete proof trie', async () => {
    const source = new MerkleStateManager()
    await source.putAccount(address, new Account(0n, 10n))
    const root = await source.getStateRoot()
    const caches = new Caches({ account: { type } })
    const state = new MerkleStateManager({
      trie: new MerklePatriciaTrie({ root, useKeyHashing: true }),
      caches,
    })
    assert.isUndefined(await state.getAccount(address))
    assert.deepEqual(caches.account!.pendingWrites(), [])
    assert.deepEqual(await state.getStateRoot(), root)
    await state.checkpoint()
    await state.revert()
    assert.deepEqual(await state.getStateRoot(), root)
  })

  it('keeps cached reads clean and restores pending writes across a revert', () => {
    const cache = new AccountCache({ type, size: 10 })
    const original = new Account(0n, 10n)
    cache.put(address, original, false, false)
    assert.deepEqual(cache.pendingWrites(), [])
    cache.checkpoint()
    cache.put(address, new Account(0n, 20n))
    assert.strictEqual(cache.pendingWrites().length, 1)
    cache.revert()
    assert.deepEqual(cache.pendingWrites(), [])
    assert.deepEqual(cache.get(address)?.accountRLP, original.serialize())
    cache.put(address, original)
    cache.put(address, original, false, false)
    assert.strictEqual(cache.pendingWrites().length, 1)
  })
})
