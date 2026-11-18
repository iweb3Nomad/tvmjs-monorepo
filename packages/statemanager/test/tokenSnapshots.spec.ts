import { RLP } from '@tvmjs/rlp'
import {
  concatBytes,
  createAccount,
  createAddressFromString,
  equalsBytes,
  tokenIdToKey,
  utf8ToBytes,
} from '@tvmjs/util'
import { assert, describe, expect, it } from 'vitest'

import { Caches, MerkleStateManager, TOKEN_REGISTRY_PREFIX } from '../src/index.ts'

const owner = createAddressFromString(`0x${'11'.repeat(20)}`)
const other = createAddressFromString(`0x${'22'.repeat(20)}`)
const T = 77777n
const U = 88888n
const holding = (id: bigint) => createAccount({ asset: { [tokenIdToKey(id)]: 5n } })

for (const cached of [false, true]) {
  describe(`persisted token snapshots, caches=${cached}`, () => {
    const options = () => ({ caches: cached ? new Caches() : undefined })

    it('restores exact token history with clearCache=false while retaining valid account and storage caches', async () => {
      const state = new MerkleStateManager(options())
      const slot = new Uint8Array(32)
      await state.putAccount(other, createAccount({ balance: 10n }))
      await state.putStorage(other, slot, new Uint8Array([42]))
      await state.putAccount(owner, holding(T))
      await state.deleteAccount(owner)
      const snapshot = await state.getStateSnapshot()
      await state.putAccount(owner, holding(U))
      await state.deleteAccount(owner)
      assert.deepEqual(await state.getStateRoot(), snapshot.stateRoot)
      assert.isTrue(await state.tokenIdExists(U))
      await state.getAccount(other)
      await state.getStorage(other, slot)
      const caches = state['_caches']
      const clear = caches?.clear.bind(caches)
      if (caches)
        caches.clear = () => {
          throw new Error('clearCache=false must retain caches')
        }
      try {
        await state.setStateSnapshot(snapshot, false)
        assert.isTrue(await state.tokenIdExists(T))
        assert.isFalse(await state.tokenIdExists(U))
        assert.strictEqual((await state.getAccount(other))!.balance, 10n)
        assert.deepEqual(await state.getStorage(other, slot), new Uint8Array([42]))
        await state.flush()
        const cold = new MerkleStateManager({ trie: state['_trie'].shallowCopy(false) })
        assert.isTrue(await cold.tokenIdExists(T))
        assert.isFalse(await cold.tokenIdExists(U))
        assert.deepEqual(await cold.getStorage(other, slot), new Uint8Array([42]))
      } finally {
        if (caches && clear) caches.clear = clear
      }
    })

    it('keeps temporary copies and their nested copies out of the registry database', async () => {
      const state = new MerkleStateManager(options())
      await state.flush()
      const backing = state['_trie'].database().db as any
      const size = backing._database.size
      for (let index = 0; index < 100; index++) {
        const copy = state.shallowCopy()
        await copy.checkpoint()
        await copy.commit()
        const nested = copy.shallowCopy()
        await nested.getStateRoot()
      }
      assert.strictEqual(backing._database.size, size)
      const trial = state.shallowCopy()
      await trial.putAccount(owner, holding(T))
      await trial.deleteAccount(owner)
      await trial.flush()
      assert.isTrue(await trial.tokenIdExists(T))
      assert.isFalse(await state.tokenIdExists(T))
      const cold = new MerkleStateManager({ trie: state['_trie'].shallowCopy(false) })
      assert.isFalse(await cold.tokenIdExists(T))
    })

    it('adopts the complete trial registry without scanning, including holderless IDs', async () => {
      const state = new MerkleStateManager(options())
      await state.putAccount(other, createAccount({ balance: 1n }))
      await state.putAccount(owner, holding(T))
      await state.flush()
      await state.deleteAccount(owner)
      const previous = await state.getStateRoot()
      const trial = state.shallowCopy()
      await trial.checkpoint()
      await trial.putAccount(owner, holding(U))
      await trial.deleteAccount(owner)
      await trial.putAccount(other, createAccount({ balance: 2n }))
      await trial.commit()
      state['_scanTokenIdsForRoot'] = async () => {
        throw new Error('adoption must not scan')
      }
      await state.adoptState(trial)
      assert.isTrue(await state.tokenIdExists(T))
      assert.isTrue(await state.tokenIdExists(U))
      assert.isUndefined(await state.getAccount(owner))
      assert.strictEqual((await state.getAccount(other))!.balance, 2n)
      const cold = new MerkleStateManager({ trie: state['_trie'].shallowCopy(false) })
      assert.isTrue(await cold.tokenIdExists(T))
      assert.isTrue(await cold.tokenIdExists(U))
      await state.setStateRoot(previous)
      assert.isTrue(await state.tokenIdExists(T))
      assert.isFalse(await state.tokenIdExists(U))
    })

    it('leaves the receiver unchanged when adoption persistence fails and supports retry', async () => {
      const state = new MerkleStateManager(options())
      await state.putAccount(other, createAccount({ balance: 1n }))
      const previous = await state.getStateRoot()
      const trial = state.shallowCopy()
      await trial.putAccount(owner, holding(T))
      const target = await trial.getStateRoot()
      const db = state['_trie'].database()
      const put = db.put.bind(db)
      db.put = async (key, value) => {
        if (equalsBytes(key, concatBytes(TOKEN_REGISTRY_PREFIX, target)))
          throw new Error('adoption write failed')
        return put(key, value)
      }
      await expect(state.adoptState(trial)).rejects.toThrow('adoption write failed')
      assert.deepEqual(state['_trie'].root(), previous)
      assert.isFalse(await state.tokenIdExists(T))
      assert.isUndefined(await state.getAccount(owner))
      db.put = put
      await state.adoptState(trial)
      assert.isTrue(await state.tokenIdExists(T))
      await trial.checkpoint()
      await expect(state.adoptState(trial)).rejects.toThrow('uncommitted checkpoints')
      await trial.revert()
    })

    it('loads legacy registry lists and retries a failed root-reference write', async () => {
      const initial = new MerkleStateManager(options())
      await initial.putAccount(other, createAccount({ balance: 1n }))
      const root = await initial.getStateRoot()
      const rootKey = concatBytes(TOKEN_REGISTRY_PREFIX, root)
      await initial['_trie'].database().put(rootKey, RLP.encode([new Uint8Array([1, 0])]))
      const state = new MerkleStateManager({
        ...options(),
        trie: initial['_trie'].shallowCopy(false),
      })
      assert.isTrue(await state.tokenIdExists(256n))
      const db = state['_trie'].database()
      const put = db.put.bind(db)
      let fail = true
      db.put = async (key, value) => {
        if (fail && equalsBytes(key, rootKey)) throw new Error('root reference failure')
        return put(key, value)
      }
      await expect(state.flush()).rejects.toThrow('root reference failure')
      fail = false
      await state.flush()
      const cold = new MerkleStateManager({ trie: state['_trie'].shallowCopy(false) })
      assert.isTrue(await cold.tokenIdExists(256n))
    })

    it('encodes an unchanged large registry once and persists only small root references', async () => {
      const state = new MerkleStateManager(options())
      for (let id = 100000n; id < 150000n; id++) state['_tokenIds'].set(id, 1n)
      state['_tokenIdsIsComplete'] = true
      const db = state['_trie'].database()
      const put = db.put.bind(db)
      const blobPrefix = utf8ToBytes('token-snapshot:')
      let encodes = 0
      let blobs = 0
      const rootWrites: number[] = []
      const encode = state['_encodeTokenIds'].bind(state)
      state['_encodeTokenIds'] = (ids) => {
        encodes++
        return encode(ids)
      }
      db.put = async (key, value) => {
        if (equalsBytes(key.slice(0, blobPrefix.length), blobPrefix)) blobs++
        if (key.length === 33 && key[0] === TOKEN_REGISTRY_PREFIX[0]) rootWrites.push(value.length)
        return put(key, value)
      }
      const initial = await state.getStateSnapshot()
      await state.getStateRoot()
      await state.setStateRoot(initial.stateRoot)
      await state.checkpoint()
      await state.revert()
      await state.getStateSnapshot()
      assert.strictEqual(encodes, 1)
      assert.strictEqual(blobs, 1)
      assert.strictEqual(rootWrites.length, 1)
      await state.putAccount(other, createAccount({ balance: 1n }))
      await state.flush()
      assert.strictEqual(encodes, 1)
      assert.strictEqual(blobs, 1)
      assert.strictEqual(rootWrites.length, 2)
      assert.isTrue(rootWrites.every((size) => size < 64))
      const cold = new MerkleStateManager({ trie: state['_trie'].shallowCopy(false) })
      assert.isTrue(await cold.tokenIdExists(149999n))
      await state.checkpoint()
      await state.putAccount(owner, holding(T))
      await state.commit()
      assert.strictEqual(encodes, 2)
      assert.strictEqual(blobs, 2)
      assert.isTrue(await state.tokenIdExists(T))
    })

    it('keeps branch writes isolated after root changes and nested copying', async () => {
      const original = new MerkleStateManager(options())
      await original.putAccount(other, createAccount({ balance: 1n }))
      const root0 = await original.getStateRoot()
      await original.putAccount(other, createAccount({ balance: 2n }))
      const root1 = await original.getStateRoot()

      const branch = original.shallowCopy(true, { persistTokenRegistry: true })
      await branch.setStateRoot(root0)
      await branch.putAccount(owner, holding(T))
      await branch.deleteAccount(owner)
      await branch.putAccount(other, createAccount({ balance: 2n }))
      assert.deepEqual(await branch.getStateRoot(), root1)
      assert.isTrue(await branch.tokenIdExists(T))

      const child = branch.shallowCopy(true, { persistTokenRegistry: true })
      await child.putAccount(owner, holding(U))
      await child.deleteAccount(owner)
      const childSnapshot = await child.getStateSnapshot()
      const branchSnapshot = await branch.getStateSnapshot()
      assert.deepEqual(childSnapshot.stateRoot, branchSnapshot.stateRoot)
      assert.notDeepEqual(childSnapshot.tokenRegistryRoot, branchSnapshot.tokenRegistryRoot)

      const coldOriginal = new MerkleStateManager({ trie: original['_trie'].shallowCopy(false) })
      const coldBranch = new MerkleStateManager({
        trie: branch['_trie'].shallowCopy(false),
        tokenRegistryNamespace: branchSnapshot.tokenRegistryNamespace,
      })
      const coldChild = new MerkleStateManager({
        trie: child['_trie'].shallowCopy(false),
        tokenRegistryNamespace: childSnapshot.tokenRegistryNamespace,
      })
      assert.isFalse(await coldOriginal.tokenIdExists(T))
      assert.isFalse(await coldOriginal.tokenIdExists(U))
      assert.isTrue(await coldBranch.tokenIdExists(T))
      assert.isFalse(await coldBranch.tokenIdExists(U))
      assert.isTrue(await coldChild.tokenIdExists(T))
      assert.isTrue(await coldChild.tokenIdExists(U))
    })

    it('persists successive registrations at the same empty account root', async () => {
      const state = new MerkleStateManager(options())
      const initial = await state.getStateSnapshot()
      const snapshots = [initial]
      for (const id of [T, U]) {
        await state.putAccount(owner, holding(id))
        await state.deleteAccount(owner)
        snapshots.push(await state.getStateSnapshot())
      }
      assert.deepEqual(snapshots[0].stateRoot, snapshots[2].stateRoot)
      assert.notDeepEqual(snapshots[0].tokenRegistryRoot, snapshots[2].tokenRegistryRoot)
      const cold = new MerkleStateManager({ trie: state['_trie'].shallowCopy(false) })
      assert.isTrue(await cold.tokenIdExists(T))
      assert.isTrue(await cold.tokenIdExists(U))

      // Exact snapshots distinguish the initial empty state from two histories
      // that also have no accounts. All three remain restorable after restart.
      for (const [index, snapshot] of snapshots.entries()) {
        await cold.setStateSnapshot(snapshot)
        assert.isFalse(await cold.tokenIdExists(999999n))
        assert.strictEqual(await cold.tokenIdExists(T), index >= 1)
        assert.strictEqual(await cold.tokenIdExists(U), index >= 2)
      }
    })

    it('restores ancestor registries after reopening and copying a nested branch', async () => {
      const original = new MerkleStateManager(options())
      await original.putAccount(other, createAccount({ balance: 1n }))
      const oldRoot = await original.getStateRoot()
      const branch = original.shallowCopy(true, { persistTokenRegistry: true })
      await branch.putAccount(owner, holding(T))
      await branch.deleteAccount(owner)
      assert.deepEqual(await branch.getStateRoot(), oldRoot)
      await branch.putAccount(other, createAccount({ balance: 2n }))
      await branch.flush()

      const child = branch.shallowCopy(true, { persistTokenRegistry: true })
      const snapshot = await child.getStateSnapshot()
      const reopened = new MerkleStateManager({
        trie: child['_trie'].shallowCopy(false),
        tokenRegistryNamespace: snapshot.tokenRegistryNamespace,
      })
      assert.isTrue(await reopened.tokenIdExists(T))
      // Persisting a reopened namespace must preserve its ancestor metadata.
      await reopened.flush()
      const grandchild = reopened.shallowCopy()
      await grandchild.setStateRoot(oldRoot)
      assert.isTrue(await grandchild.tokenIdExists(T))
      await reopened.setStateRoot(oldRoot)
      assert.isTrue(await reopened.tokenIdExists(T))
      const coldOriginal = new MerkleStateManager({ trie: original['_trie'].shallowCopy(false) })
      assert.isFalse(await coldOriginal.tokenIdExists(T))
    })

    it('leaves the live state intact when target-registry reading fails, and supports retry', async () => {
      const state = new MerkleStateManager(options())
      await state.putAccount(owner, holding(T))
      const target = await state.getStateRoot()
      await state.setStateRoot(state['_trie'].EMPTY_TRIE_ROOT)
      await state.putAccount(owner, holding(U))
      const previous = await state.getStateRoot()
      state['_tokenIdsByRoot'].clear()
      const db = state['_trie'].database()
      const get = db.get.bind(db)
      db.get = async (key) => {
        if (equalsBytes(key, concatBytes(TOKEN_REGISTRY_PREFIX, target))) {
          throw new Error('target registry read failed')
        }
        return get(key)
      }
      await expect(state.setStateRoot(target)).rejects.toThrow('target registry read failed')
      assert.deepEqual(state['_trie'].root(), previous)
      assert.isTrue(await state.tokenIdExists(U))
      assert.isFalse(await state.tokenIdExists(T))
      assert.strictEqual((await state.getAccount(owner))!.getTokenBalance(U), 5n)
      db.get = get
      await state.setStateRoot(target)
      assert.isTrue(await state.tokenIdExists(T))
      assert.isFalse(await state.tokenIdExists(U))
    })

    it('retries failed registry writes without losing registrations', async () => {
      const state = new MerkleStateManager(options())
      await state.putAccount(owner, holding(T))
      await state.flush()
      await state.deleteAccount(owner)
      const db = state['_trie'].database()
      const put = db.put.bind(db)
      db.put = async (key, value) => {
        if (key[0] === TOKEN_REGISTRY_PREFIX[0]) throw new Error('registry write failed')
        return put(key, value)
      }
      await expect(state.flush()).rejects.toThrow('registry write failed')
      db.put = put
      await state.flush()
      const cold = new MerkleStateManager({ trie: state['_trie'].shallowCopy(false) })
      assert.isTrue(await cold.tokenIdExists(T))
    })

    it('does not persist registrations from reverted nested checkpoints', async () => {
      const state = new MerkleStateManager(options())
      await state.putAccount(other, createAccount({ balance: 1n }))
      await state.flush()
      await state.checkpoint()
      await state.checkpoint()
      await state.putAccount(owner, holding(T))
      await state.deleteAccount(owner)
      await state.commit()
      await state.revert()
      const cold = new MerkleStateManager({ trie: state['_trie'].shallowCopy(false) })
      assert.isFalse(await cold.tokenIdExists(T))
    })
  })
}
