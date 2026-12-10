import { bytesToHex, hexToBytes } from '@tvmjs/util'
import { TronWeb, utils } from 'tronweb'
import { assert, describe, expect, it } from 'vitest'

import { nodeCore } from '../../src/core/nodeAccess.ts'
import { CONTRACT_TYPE } from '../../src/dialect/tron/contractTypes.ts'
import { transactionToPb } from '../../src/dialect/tron/wallet/encode.ts'
import { ProtobufParseError } from '../../src/dialect/tron/wallet/types.ts'
import { TronNode } from '../../src/node.ts'
import { TronProvider } from '../../src/provider.ts'

import type { SignedTronTx } from '../../src/dialect/tron/wallet/types.ts'

async function fixture() {
  const node = await TronNode.create()
  const provider = new TronProvider(node)
  const [key, peer] = (await node.admin.accounts()).privateKeys
  const owner = TronWeb.address.fromPrivateKey(key) as string
  const draft = await provider.request({
    method: 'wallet/createtransaction',
    params: {
      owner_address: owner,
      to_address: TronWeb.address.fromPrivateKey(peer) as string,
      amount: 1,
    },
  })
  if ('Error' in draft) throw new Error(draft.Error)
  const signed = utils.crypto.signTransaction(key, draft) as unknown as SignedTronTx
  return { node, provider, key, owner, signed }
}

describe('broadcast signature and protobuf validation', () => {
  for (const prefix of ['0x', '0X']) {
    it.each([0, 1, 2, 3])(
      `canonicalizes ${prefix} signatures with %s trailing bytes`,
      async (trailing) => {
        const { node, provider, signed } = await fixture()
        const canonical = signed.signature![0].toLowerCase() + 'ab'.repeat(trailing)
        signed.signature = [prefix + canonical.toUpperCase()]
        const before = structuredClone(signed)
        const reply = await provider.request({
          method: 'wallet/broadcasttransaction',
          params: signed,
        })
        assert.isTrue(reply.result, JSON.stringify(reply))
        assert.deepEqual(signed, before)
        const stored = nodeCore(node).txs.get(reply.txid!)!.transaction as SignedTronTx
        assert.deepEqual(stored.signature, [canonical.toUpperCase()])
      },
    )
  }

  it.each([false, true])(
    'rejects malformed signatures before mutation (unlocked=%s)',
    async (unlocked) => {
      const { node, provider, owner, signed } = await fixture()
      if (unlocked) await node.tre.unlockedAccounts(owner)
      const signature = signed.signature![0]
      const height = nodeCore(node).blocks.height()
      for (const malformed of [signature + 'a', 'gg'.repeat(65), '0x0x' + signature, 123]) {
        const invalid = { ...signed, signature: [malformed] } as SignedTronTx
        const reply = await provider.request({
          method: 'wallet/broadcasttransaction',
          params: invalid,
        })
        assert.isFalse(reply.result)
        if (!('code' in reply)) throw new Error('Expected a broadcast rejection')
        assert.strictEqual(reply.code, 'SIGERROR')
        assert.strictEqual(nodeCore(node).blocks.height(), height)
        assert.isUndefined(nodeCore(node).txs.get(signed.txID))
      }
      const retry = await provider.request({
        method: 'wallet/broadcasttransaction',
        params: signed,
      })
      assert.isTrue(retry.result, JSON.stringify(retry))
    },
  )

  it.each([CONTRACT_TYPE.TransferContract, CONTRACT_TYPE.CancelAllUnfreezeV2Contract])(
    'rejects an UnfreezeAsset Any with mismatched contract enum %s',
    async (type) => {
      const { node, provider, key, owner } = await fixture()
      const start = nodeCore(node).head().timestampMs + 60_000
      const issue = await provider.request({
        method: 'wallet/createassetissue',
        params: {
          owner_address: owner,
          name: 'MismatchAsset',
          abbr: 'MA',
          total_supply: 100,
          frozen_supply: [{ frozen_amount: 5, frozen_days: 1 }],
          trx_num: 1,
          num: 1,
          start_time: start,
          end_time: start + 2 * 86_400_000,
          url: 'https://asset.invalid',
          visible: true,
        },
      })
      if ('Error' in issue) throw new Error(issue.Error)
      const issued = await provider.request({
        method: 'wallet/broadcasttransaction',
        params: utils.crypto.signTransaction(key, issue),
      })
      assert.isTrue(issued.result, JSON.stringify(issued))
      await node.tre.increaseTime(86_461)
      const draft = await provider.request({
        method: 'wallet/unfreezeasset',
        params: { owner_address: owner, visible: true },
      })
      if ('Error' in draft) throw new Error(draft.Error)
      const packet = transactionToPb(draft as unknown as SignedTronTx) as unknown as {
        getRawData(): {
          getContractList(): { setType(value: number): void }[]
          serializeBinary(): Uint8Array
        }
        addSignature(value: Uint8Array): void
        serializeBinary(): Uint8Array
      }
      const raw = packet.getRawData()
      raw.getContractList()[0].setType(type)
      const txID = utils.ethersUtils.sha256(raw.serializeBinary()).slice(2)
      packet.addSignature(
        hexToBytes(`0x${utils.crypto.signTransaction(key, { txID }).signature![0]}`),
      )
      const height = nodeCore(node).blocks.height()
      await expect(
        provider.request({
          method: 'wallet/broadcasthex',
          params: { transaction: bytesToHex(packet.serializeBinary()) },
        }),
      ).rejects.toBeInstanceOf(ProtobufParseError)
      assert.strictEqual(nodeCore(node).blocks.height(), height)
      assert.isUndefined(nodeCore(node).txs.get(txID))
    },
  )
})
