import { rejects } from 'node:assert/strict'

import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@tvmjs/util'
import { TronWeb, utils } from 'tronweb'
import { assert, describe, it, vi } from 'vitest'

import { nodeCore } from '../../src/core/nodeAccess.ts'
import { parseTronAddress } from '../../src/dialect/tron/address.ts'
import { TronNode } from '../../src/node.ts'
import { TronProvider } from '../../src/provider.ts'
import { startHttpServer } from '../../src/transport/httpServer.ts'
import { probeState } from '../stateProbe.ts'

import type { SignedTronTx } from '../../src/dialect/tron/wallet/types.ts'

const varint = (value: number): Uint8Array => {
  const bytes: number[] = []
  for (; value > 127; value = Math.floor(value / 128)) bytes.push((value & 127) | 128)
  return Uint8Array.from([...bytes, value])
}
const field = (id: number, bytes: Uint8Array) =>
  concatBytes(varint(id * 8 + 2), varint(bytes.length), bytes)

interface TransactionPb {
  getRawData(): {
    serializeBinary(): Uint8Array
    getContractList(): {
      getParameter(): { getValue_asU8(): Uint8Array; setValue(value: Uint8Array): void }
    }[]
  }
  addSignature(value: Uint8Array): void
  serializeBinary(): Uint8Array
}

function packetFor(
  unsigned: SignedTronTx,
  privateKey: string,
  nameFields: Uint8Array[],
  trailingFields = new Uint8Array(),
) {
  const packet = utils.transaction.txJsonToPb(unsigned as never) as unknown as TransactionPb
  const raw = packet.getRawData()
  const parameter = raw.getContractList()[0].getParameter()
  const proto = (
    globalThis as unknown as {
      TronWebProto: {
        CreateSmartContract: {
          deserializeBinary(bytes: Uint8Array): {
            getNewContract(): { serializeBinary(): Uint8Array }
          }
        }
      }
    }
  ).TronWebProto
  const smart = proto.CreateSmartContract.deserializeBinary(parameter.getValue_asU8())
    .getNewContract()
    .serializeBinary()
  const owner = String(unsigned.raw_data.contract[0].parameter.value.owner_address)
  // SmartContract.name is field 7 (string). Inject the original bytes without
  // allowing the JS generated string setter to normalize them before signing.
  parameter.setValue(
    concatBytes(
      field(1, hexToBytes(`0x${owner}`)),
      field(2, concatBytes(smart, ...nameFields.map((name) => field(7, name)), trailingFields)),
    ),
  )
  const rawBytes = raw.serializeBinary()
  const id = utils.ethersUtils.sha256(rawBytes).slice(2)
  const signature = utils.crypto.signTransaction(privateKey, { txID: id }).signature![0]
  packet.addSignature(hexToBytes(`0x${signature}`))
  const address = `41${utils.ethersUtils.keccak256(`0x${id}${owner}`).slice(-40)}`
  return {
    id,
    address,
    rawHex: bytesToHex(rawBytes).slice(2),
    wireHex: bytesToHex(packet.serializeBinary()).slice(2),
  }
}

// Source-derived expectations from VMActuator.checkContractNameLength at
// java-tron 5c449a18a2bb995d3b688d1587e664d909b473c7; live Java comparison pending.
describe('fork-gated protobuf contract name byte limit', () => {
  for (const forkVersion of ['4.8.2.1', '4.8.2.2', '4.8.2.3']) {
    it.each([
      {
        label: '32 ASCII bytes',
        bytes: utf8ToBytes('a'.repeat(32)),
        text: 'a'.repeat(32),
        legacy: true,
        current: true,
      },
      {
        label: 'empty name',
        bytes: new Uint8Array(),
        text: '',
        legacy: true,
        current: true,
      },
      {
        label: 'BOM included in 33-byte name',
        bytes: utf8ToBytes(`\ufeff${'a'.repeat(30)}`),
        text: `\ufeff${'a'.repeat(30)}`,
        legacy: false,
        current: false,
      },
      {
        label: '33 ASCII bytes',
        bytes: utf8ToBytes('a'.repeat(33)),
        text: 'a'.repeat(33),
        legacy: false,
        current: false,
      },
      {
        label: '32 multibyte bytes',
        bytes: utf8ToBytes('😀'.repeat(8)),
        text: '😀'.repeat(8),
        legacy: true,
        current: true,
      },
      {
        label: '33 multibyte bytes',
        bytes: utf8ToBytes(`${'😀'.repeat(8)}x`),
        text: `${'😀'.repeat(8)}x`,
        legacy: false,
        current: false,
      },
      {
        label: '32 invalid continuation bytes',
        bytes: new Uint8Array(32).fill(0x80),
        text: '\ufffd'.repeat(32),
        legacy: false,
        current: true,
      },
      {
        label: '33 invalid continuation bytes',
        bytes: new Uint8Array(33).fill(0x80),
        text: '\ufffd'.repeat(33),
        legacy: false,
        current: false,
      },
      {
        label: 'truncated trailing sequence',
        bytes: concatBytes(utf8ToBytes('a'.repeat(31)), Uint8Array.of(0xc2)),
        text: `${'a'.repeat(31)}\ufffd`,
        legacy: false,
        current: true,
      },
      {
        label: 'UTF-8 encoded surrogates',
        bytes: hexToBytes(`0x${'eda080'.repeat(10)}`),
        text: '\ufffd'.repeat(10),
        legacy: true,
        current: true,
      },
    ])(
      `uses signed bytes for $label, fork=${forkVersion}`,
      async ({ bytes, text, legacy, current }) => {
        const node = await TronNode.create({ runtime: { common: { forkVersion } } })
        const provider = new TronProvider(node)
        const [key] = (await node.admin.accounts()).privateKeys
        const owner = TronWeb.address.toHex(TronWeb.address.fromPrivateKey(key) as string)
        const unsigned = (await provider.request({
          method: 'wallet/deploycontract',
          params: {
            owner_address: owner,
            bytecode: '600160006000f3',
            abi: [],
            consume_user_resource_percent: 100,
            origin_energy_limit: 1,
            fee_limit: 100_000_000,
          },
        })) as unknown as SignedTronTx
        const packet = packetFor(unsigned, key, [bytes])
        const before = await probeState(node)
        const reply = await provider.request({
          method: 'wallet/broadcasthex',
          params: { transaction: packet.wireHex },
        })
        const accepted = forkVersion === '4.8.2.1' ? legacy : current
        assert.strictEqual(reply.result, accepted, JSON.stringify(reply))
        assert.strictEqual(reply.txid, packet.id)
        if (!accepted) {
          assert.strictEqual(reply.code, 'CONTRACT_VALIDATE_ERROR')
          assert.strictEqual(
            reply.message,
            "Contract validate error : contractName's length cannot be greater than 32",
          )
          assert.deepEqual(await probeState(node), before)
          return
        }
        const info = await provider.request({
          method: 'wallet/gettransactioninfobyid',
          params: { value: packet.id },
        })
        assert.strictEqual(info.receipt?.result, 'SUCCESS')
        const contract = await provider.request({
          method: 'wallet/getcontract',
          params: { value: packet.address },
        })
        assert.strictEqual(contract.name ?? '', text)
        const account = await provider.request({
          method: 'wallet/getaccount',
          params: { address: packet.address },
        })
        assert.strictEqual(account.account_name ?? '', bytesToHex(utf8ToBytes(text)).slice(2))
        const stored = await provider.request({
          method: 'wallet/gettransactionbyid',
          params: { value: packet.id },
        })
        assert.strictEqual(stored.raw_data_hex, packet.rawHex)
        assert.strictEqual(stored.txID, packet.id)
        const root = await nodeCore(node).stateManager.getStateRoot()
        const trace = await node.debug.traceTransaction(packet.id)
        assert.isFalse(trace.failed)
        assert.strictEqual(BigInt(trace.gas), info.receipt!.energy_usage_total)
        assert.deepEqual(await nodeCore(node).stateManager.getStateRoot(), root)
        assert.isDefined(await nodeCore(node).getAccount(parseTronAddress(packet.address)))
      },
    )
  }

  it.each([false, true])(
    'uses the last repeated name field (valid last: %s)',
    async (validLast) => {
      const node = await TronNode.create()
      const provider = new TronProvider(node)
      const [key] = (await node.admin.accounts()).privateKeys
      const owner = TronWeb.address.toHex(TronWeb.address.fromPrivateKey(key) as string)
      const unsigned = (await provider.request({
        method: 'wallet/deploycontract',
        params: {
          owner_address: owner,
          bytecode: '600160006000f3',
          abi: [],
          consume_user_resource_percent: 100,
          origin_energy_limit: 1,
          fee_limit: 100_000_000,
        },
      })) as unknown as SignedTronTx
      const valid = Uint8Array.of(0x80)
      const invalid = new Uint8Array(33).fill(0x80)
      const packet = packetFor(unsigned, key, validLast ? [invalid, valid] : [valid, invalid])
      const reply = await provider.request({
        method: 'wallet/broadcasthex',
        params: { transaction: packet.wireHex },
      })
      assert.strictEqual(reply.result, validLast)
      assert.strictEqual(reply.txid, packet.id)
      if (validLast) {
        const contract = await provider.request({
          method: 'wallet/getcontract',
          params: { value: packet.address },
        })
        assert.strictEqual(contract.name, '\ufffd')
      } else {
        assert.strictEqual(reply.code, 'CONTRACT_VALIDATE_ERROR')
      }
    },
  )

  it('retains adjacent contract hash fields when projecting an invalid name', async () => {
    const node = await TronNode.create()
    const provider = new TronProvider(node)
    const [key] = (await node.admin.accounts()).privateKeys
    const owner = TronWeb.address.toHex(TronWeb.address.fromPrivateKey(key) as string)
    const unsigned = (await provider.request({
      method: 'wallet/deploycontract',
      params: {
        owner_address: owner,
        bytecode: '',
        abi: [],
        consume_user_resource_percent: 100,
        origin_energy_limit: 1,
        fee_limit: 100_000_000,
      },
    })) as unknown as SignedTronTx
    // A truncated name must not consume the following code_hash (field 9).
    const packet = packetFor(
      unsigned,
      key,
      [Uint8Array.of(0xc2)],
      field(9, new Uint8Array(32).fill(1)),
    )
    const reply = await provider.request({
      method: 'wallet/broadcasthex',
      params: { transaction: packet.wireHex },
    })
    assert.isTrue(reply.result)
    const info = await provider.request({
      method: 'wallet/gettransactioninfobyid',
      params: { value: packet.id },
    })
    assert.strictEqual(info.receipt?.result, 'OUT_OF_TIME')
    assert.isUndefined(await nodeCore(node).getAccount(parseTronAddress(packet.address)))
    const trace = await node.debug.traceTransaction(packet.id)
    assert.isTrue(trace.failed)
    assert.strictEqual(BigInt(trace.gas), info.receipt!.energy_usage_total)
  })

  it('keeps raw-name validation through HTTP, pending execution, failed sealing and retry', async () => {
    const node = await TronNode.create()
    const provider = new TronProvider(node)
    const core = nodeCore(node)
    const started = await startHttpServer(provider, { port: 0 })
    await node.tre.blockTime(30)
    try {
      const [key] = (await node.admin.accounts()).privateKeys
      const owner = TronWeb.address.toHex(TronWeb.address.fromPrivateKey(key) as string)
      const unsigned = (await provider.request({
        method: 'wallet/deploycontract',
        params: {
          owner_address: owner,
          bytecode: '600160006000f3',
          abi: [],
          consume_user_resource_percent: 100,
          origin_energy_limit: 1,
          fee_limit: 100_000_000,
        },
      })) as unknown as SignedTronTx
      const packet = packetFor(unsigned, key, [new Uint8Array(32).fill(0x80)])
      const response = await fetch(`${started.url}/wallet/broadcasthex`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ transaction: packet.wireHex }),
      })
      assert.strictEqual(response.status, 200)
      assert.isTrue((await response.json()).result)
      assert.isUndefined(await core.getAccount(parseTronAddress(packet.address)))
      const before = await probeState(node)
      const spy = vi.spyOn(core, 'sealBlock').mockRejectedValueOnce(new Error('name block fault'))
      try {
        await rejects(node.tre.mine(), /name block fault/)
      } finally {
        spy.mockRestore()
      }
      assert.deepEqual(await probeState(node), before)
      await node.tre.mine()
      const contract = await provider.request({
        method: 'wallet/getcontract',
        params: { value: packet.address },
      })
      assert.strictEqual(contract.name, '\ufffd'.repeat(32))
      const info = await provider.request({
        method: 'wallet/gettransactioninfobyid',
        params: { value: packet.id },
      })
      const trace = await node.debug.traceTransaction(packet.id)
      assert.isFalse(trace.failed)
      assert.strictEqual(BigInt(trace.gas), info.receipt!.energy_usage_total)
    } finally {
      await node.tre.blockTime(0)
      started.server.close()
    }
  })
})
