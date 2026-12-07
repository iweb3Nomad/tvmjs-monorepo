import { MerklePatriciaTrie, createMPT } from '@tvmjs/mpt'
import { Account, Address, MapDB, bytesToHex } from '@tvmjs/util'
import { assert, describe, expect, it, vi } from 'vitest'

import { Caches, MerkleStateManager } from '../src/index.ts'

const address = new Address(new Uint8Array(20).fill(1))
const slot = new Uint8Array(32)

describe('Merkle state failure recovery', () => {
  for (const cached of [false, true]) {
    for (const prefixStorageTrieKeys of [false, true]) {
      it(`retains committed storage across nested rollback and cold reads (cache=${cached}, prefix=${prefixStorageTrieKeys})`, async () => {
        const db = new MapDB<string, string | Uint8Array>()
        const trie = new MerklePatriciaTrie({ db, useKeyHashing: true, useNodePruning: true })
        const state = new MerkleStateManager({
          trie,
          prefixStorageTrieKeys,
          caches: cached ? new Caches() : undefined,
        })
        await state.putAccount(address, new Account(0n, 100n))
        await state.putStorage(address, slot, Uint8Array.of(1))
        const root = await state.getStateRoot()
        await state.checkpoint()
        await state.putStorage(address, slot, Uint8Array.of(2))
        await state.checkpoint()
        await state.putStorage(address, slot, Uint8Array.of(3))
        await state.commit()
        await state.revert()
        assert.deepEqual(await state.getStateRoot(), root)
        assert.deepEqual(await state.getStorage(address, slot), Uint8Array.of(1))
        const cold = new MerkleStateManager({
          trie: new MerklePatriciaTrie({ db, root, useKeyHashing: true, useNodePruning: true }),
          prefixStorageTrieKeys,
        })
        assert.deepEqual(await cold.getStorage(address, slot), Uint8Array.of(1))
        await state.checkpoint()
        await state.putStorage(address, slot, Uint8Array.of(4))
        await state.commit()
        const nextRoot = await state.getStateRoot()
        const next = new MerkleStateManager({
          trie: new MerklePatriciaTrie({ db, root: nextRoot, useKeyHashing: true }),
          prefixStorageTrieKeys,
        })
        assert.deepEqual(await next.getStorage(address, slot), Uint8Array.of(4))
      })

      for (const operation of ['commit', 'revert'] as const) {
        it(`preserves the persisted world root before and after ${operation} (cache=${cached}, prefix=${prefixStorageTrieKeys})`, async () => {
          const db = new MapDB<string, string | Uint8Array>()
          const options = { db, useKeyHashing: true, useRootPersistence: true }
          const state = new MerkleStateManager({
            trie: await createMPT(options),
            prefixStorageTrieKeys,
            caches: cached ? new Caches() : undefined,
          })
          await state.putAccount(address, new Account(0n, 100n))
          await state.putStorage(address, slot, Uint8Array.of(1))
          const root = await state.getStateRoot()
          const reopen = async () =>
            new MerkleStateManager({
              trie: await createMPT(options),
              prefixStorageTrieKeys,
            })
          await state.checkpoint()
          await state.putStorage(address, slot, Uint8Array.of(2))
          const pending = await reopen()
          assert.deepEqual(await pending.getStateRoot(), root)
          assert.strictEqual((await pending.getAccount(address))?.balance, 100n)
          assert.deepEqual(await pending.getStorage(address, slot), Uint8Array.of(1))
          await state[operation]()
          const current = await reopen()
          assert.deepEqual(await current.getStateRoot(), await state.getStateRoot())
          assert.deepEqual(
            await current.getStorage(address, slot),
            Uint8Array.of(operation === 'commit' ? 2 : 1),
          )
        })
      }
    }
  }

  it('copies current token registrations when code flush fails after consuming the checkpoint', async () => {
    const state = new MerkleStateManager({
      caches: new Caches({ account: { size: 0 }, storage: { size: 0 } }),
    })
    await state.putAccount(address, new Account())
    await state.getStateRoot()
    await state.checkpoint()
    const account = (await state.getAccount(address))!
    account.asset = { '1000001': 1n }
    await state.putAccount(address, account)
    await state.putCode(address, Uint8Array.of(0))
    const error = new Error('injected code flush failure')
    const db = state['_getCodeDB']()
    const put = vi.spyOn(db, 'put').mockRejectedValueOnce(error)
    await expect(state.commit()).rejects.toBe(error)
    assert.strictEqual(state.checkpointDepth, 0)
    assert.strictEqual(state['_trie'].database().checkpoints.length, 0)
    assert.isUndefined(state['_preCheckpointTokenIdsCache'])
    const copy = state.shallowCopy()
    assert.strictEqual(bytesToHex(copy['_trie'].root()), bytesToHex(state['_trie'].root()))
    assert.isTrue(await copy.tokenIdExists(1000001n))
    put.mockRestore()
    await state.flush()
    assert.deepEqual(await state.getCode(address), Uint8Array.of(0))
    assert.isTrue(await state.shallowCopy().tokenIdExists(1000001n))
  })

  it('rejects an invalid account scan instead of reporting complete empty state', async () => {
    const trie = new MerklePatriciaTrie({ useKeyHashing: true })
    await trie.put(address.bytes, Uint8Array.of(0xc0))
    const state = new MerkleStateManager({ trie })
    await expect(state['_scanTokenIdsForRoot'](trie.root())).rejects.toThrow()
    await trie.put(new Address(new Uint8Array(20).fill(2)).bytes, new Account().serialize())
    await expect(state['_scanTokenIdsForRoot'](trie.root())).rejects.toThrow()
  })
})
