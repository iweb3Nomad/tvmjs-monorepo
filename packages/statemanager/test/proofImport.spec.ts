import { Account, Address, bytesToHex, hexToBytes } from '@tvmjs/util'
import { assert, describe, expect, it } from 'vitest'

import {
  Caches,
  MerkleStateManager,
  addMerkleStateProofData,
  addMerkleStateStorageProof,
  fromMerkleStateProof,
  getMerkleStateProof,
  verifyMerkleStateProof,
} from '../src/index.ts'

import type { MapDB } from '@tvmjs/util'

const address = new Address(new Uint8Array(20).fill(1))
const otherAddress = new Address(new Uint8Array(20).fill(2))
const absentAddress = new Address(new Uint8Array(20).fill(3))
const slots = [new Uint8Array(32), new Uint8Array(32).fill(1)]
const values = [hexToBytes('0xdeadbeef'), hexToBytes('0xabcd')]

async function fixture() {
  const source = new MerkleStateManager()
  await source.putAccount(address, new Account(1n, 10n))
  await source.putAccount(otherAddress, new Account(2n, 20n))
  for (const [index, slot] of slots.entries()) {
    await source.putStorage(otherAddress, slot, values[index])
  }
  const accountProof = await getMerkleStateProof(source, address)
  const storageProof = await getMerkleStateProof(source, otherAddress, slots)
  const absentProof = await getMerkleStateProof(source, absentAddress)
  const forged = {
    ...accountProof,
    storageHash: storageProof.storageHash,
    storageProof: storageProof.storageProof,
  }
  return { source, accountProof, storageProof, absentProof, forged }
}

function snapshot(state: MerkleStateManager) {
  const db = state['_trie'].database().db as MapDB<string, Uint8Array>
  return {
    root: state['_trie'].root().slice(),
    nodes: new Map(db._database),
    storageRoots: Object.fromEntries(
      Object.entries(state['_storageTries']).map(([key, trie]) => [key, bytesToHex(trie.root())]),
    ),
  }
}

for (const prefixStorageTrieKeys of [false, true]) {
  for (const cached of [false, true]) {
    describe(`safe proof import (storage prefix=${prefixStorageTrieKeys}, caches=${cached})`, () => {
      function options() {
        return { prefixStorageTrieKeys, caches: cached ? new Caches() : undefined }
      }

      it('rejects another account storage root when constructing a state manager', async () => {
        const { forged } = await fixture()
        await expect(fromMerkleStateProof(forged, true, options())).rejects.toThrow(/storageHash/)
      })

      it('rejects another account storage root without changing an existing state manager', async () => {
        const { accountProof, forged } = await fixture()
        const state = await fromMerkleStateProof(accountProof, true, options())
        assert.deepEqual(await state.getStorage(address, slots[0]), new Uint8Array())
        const before = snapshot(state)

        await expect(addMerkleStateProofData(state, forged, true)).rejects.toThrow(/storageHash/)

        assert.deepEqual(snapshot(state), before)
        assert.deepEqual(await state.getStorage(address, slots[0]), new Uint8Array())
        assert.strictEqual((await state.getAccount(address))!.balance, 10n)
      })

      it('binds the direct storage importer to the authenticated account', async () => {
        const { accountProof, storageProof } = await fixture()
        const state = await fromMerkleStateProof(accountProof, true, options())
        const before = snapshot(state)

        await expect(
          addMerkleStateStorageProof(
            state,
            storageProof.storageProof,
            storageProof.storageHash,
            address,
            true,
          ),
        ).rejects.toThrow(/storageHash/)

        assert.deepEqual(snapshot(state), before)
      })

      it.each(['add', 'construct'] as const)(
        'validates the whole batch before importing any nodes (%s)',
        async (entry) => {
          const { source, storageProof, forged } = await fixture()
          const state = new MerkleStateManager(options())
          state['_trie'].root(await source.getStateRoot())
          const before = snapshot(state)
          const batch = [storageProof, forged]

          await expect(
            entry === 'add'
              ? addMerkleStateProofData(state, batch, true)
              : fromMerkleStateProof(batch, true, { ...options(), trie: state['_trie'] }),
          ).rejects.toThrow(/storageHash/)

          assert.deepEqual(snapshot(state), before)
        },
      )

      it('rejects a later invalid storage proof without importing earlier valid slots', async () => {
        const { source, accountProof, storageProof } = await fixture()
        const state = await fromMerkleStateProof(accountProof, true, options())
        await addMerkleStateProofData(state, { ...storageProof, storageProof: [] }, true)
        const before = snapshot(state)
        const invalid = [
          storageProof.storageProof[0],
          { ...storageProof.storageProof[1], value: '0xff' as const },
        ]

        await expect(
          addMerkleStateStorageProof(state, invalid, storageProof.storageHash, otherAddress, true),
        ).rejects.toThrow(/does not match storage/)

        assert.deepEqual(snapshot(state), before)
        assert.deepEqual(state['_trie'].root(), await source.getStateRoot())
      })

      it('imports valid accounts and storage slots through all entry points', async () => {
        const { accountProof, storageProof, absentProof } = await fixture()
        const state = await fromMerkleStateProof(
          [accountProof, storageProof, absentProof],
          true,
          options(),
        )
        assert.strictEqual((await state.getAccount(address))!.nonce, 1n)
        assert.strictEqual((await state.getAccount(otherAddress))!.balance, 20n)
        assert.isUndefined(await state.getAccount(absentAddress))
        for (const [index, slot] of slots.entries()) {
          assert.deepEqual(await state.getStorage(address, slot), new Uint8Array())
          assert.deepEqual(await state.getStorage(otherAddress, slot), values[index])
        }

        const partial = await fromMerkleStateProof(accountProof, true, options())
        await addMerkleStateProofData(partial, { ...storageProof, storageProof: [] }, true)
        await addMerkleStateStorageProof(
          partial,
          storageProof.storageProof,
          storageProof.storageHash,
          otherAddress,
          true,
        )
        for (const [index, slot] of slots.entries()) {
          assert.deepEqual(await partial.getStorage(otherAddress, slot), values[index])
        }
      })

      it('accepts empty storage proofs for existing accounts', async () => {
        const { source } = await fixture()
        const proof = await getMerkleStateProof(source, address, slots)
        const state = await fromMerkleStateProof(proof, true, options())
        assert.isTrue(await verifyMerkleStateProof(state, proof))
        for (const slot of slots)
          assert.deepEqual(await state.getStorage(address, slot), new Uint8Array())
      })

      it('rejects storage entries for an authenticated nonexistent account', async () => {
        const { absentProof, storageProof } = await fixture()
        const proof = { ...absentProof, storageProof: storageProof.storageProof }
        await expect(fromMerkleStateProof(proof, true, options())).rejects.toThrow(
          /nonexistent account/,
        )
      })

      it('does not treat a missing account path as proof of nonexistence', async () => {
        const { source } = await fixture()
        const state = new MerkleStateManager(options())
        state['_trie'].root(await source.getStateRoot())
        const before = snapshot(state)
        await expect(
          addMerkleStateStorageProof(
            state,
            [],
            bytesToHex(state['_trie'].EMPTY_TRIE_ROOT),
            absentAddress,
            true,
          ),
        ).rejects.toThrow(/Missing node/)
        assert.deepEqual(snapshot(state), before)
      })
    })
  }
}

it('does not authenticate storage roots from pending cached account changes', async () => {
  const { accountProof, storageProof } = await fixture()
  const state = await fromMerkleStateProof(accountProof, true, { caches: new Caches() })
  const account = (await state.getAccount(address))!
  account.storageRoot = hexToBytes(storageProof.storageHash)
  await state.putAccount(address, account)
  const before = snapshot(state)

  await expect(
    addMerkleStateStorageProof(
      state,
      storageProof.storageProof,
      storageProof.storageHash,
      address,
      true,
    ),
  ).rejects.toThrow(/storageHash/)

  assert.deepEqual(snapshot(state), before)
  assert.deepEqual((await state.getAccount(address))!.storageRoot, account.storageRoot)
})

it('preserves the explicit unsafe storage import behavior', async () => {
  const { forged } = await fixture()
  const state = await fromMerkleStateProof(forged, false)
  assert.deepEqual(await state.getStorage(address, slots[0]), values[0])
})

it('applies safe=false consistently to every proof in a batch', async () => {
  const { source, accountProof } = await fixture()
  await source.putAccount(address, new Account(3n, 99n))
  const laterProof = await getMerkleStateProof(source, address)
  const state = await fromMerkleStateProof([accountProof, laterProof], false)
  assert.strictEqual((await state.getAccount(address))!.balance, 10n)
  await state.setStateRoot(await source.getStateRoot())
  assert.strictEqual((await state.getAccount(address))!.balance, 99n)
})
