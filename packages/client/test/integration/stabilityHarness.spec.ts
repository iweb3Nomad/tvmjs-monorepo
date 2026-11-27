import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { assert, it } from 'vitest'

import fixtures from '../stability/contracts.json' with { type: 'json' }

const execute = promisify(execFile)
const entry = new URL('../stability/run.ts', import.meta.url).pathname

it('binds the compiled stability fixtures to their Solidity source', async () => {
  const source = await readFile(new URL('../stability/Workload.sol', import.meta.url))
  assert.strictEqual(createHash('sha256').update(source).digest('hex'), fixtures.sourceSha256)
  assert.strictEqual(fixtures.settings.evmVersion, 'paris')
})

it.each([false, true])(
  'exercises real HTTP state checks and reports a short run honestly, RSS guard=%s',
  async (guard) => {
    const output = await mkdtemp(join(tmpdir(), 'tvmjs-stability-test-'))
    try {
      let exitCode = 0
      try {
        await execute(
          process.execPath,
          [
            '--import',
            'tsx',
            '--conditions=typescript',
            entry,
            '--seconds=60',
            `--max-batches=${guard ? 1 : 2}`,
            '--clients=50',
            '--warmup=1',
            '--min-transactions=1',
            `--max-rss-mib=${guard ? 1 : 2048}`,
            `--output=${output}`,
          ],
          { timeout: 30000, maxBuffer: 1000000 },
        )
      } catch (error) {
        const result = error as { code?: number; stdout?: string }
        exitCode = result.code ?? -1
        if (!guard || exitCode !== 1) throw error
      }
      const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'))
      assert.strictEqual(exitCode, guard ? 1 : 0)
      assert.strictEqual(report.status, guard ? 'failed' : 'completed')
      assert.isFalse(report.formalAcceptance)
      assert.isFalse(report.gates.duration)
      assert.isFalse(report.gates.memory)
      assert.isFalse(report.gates.transactions)
      assert.strictEqual(report.gates.lightweightDiagnostics, report.observed.traceRequests > 0)
      if (!guard) assert.isTrue(report.gates.lightweightDiagnostics)
      assert.isFalse(report.gates.productionSwapWorkload)
      assert.isAbove(report.observed.transactions, 0)
      assert.isAbove(report.observed.checks, 0)
      for (const category of ['native', 'contract', 'failure', 'debug'])
        assert.isAbove(report.observed.counters[category], 0)
      assert.strictEqual(report.observed.timeouts, 0)
      assert.strictEqual(report.observed.requestsOver5s, 0)
      assert.isAbove(report.observed.lastServerMetrics.retainedTransactions, 0)
      if (guard) assert.match(report.failure, /RSS .* exceeded limit/)
      else assert.isNull(report.failure)
      assert.lengthOf(report.environment.files['Workload.sol'], 64)
    } finally {
      await rm(output, { recursive: true, force: true })
    }
  },
  30000,
)
