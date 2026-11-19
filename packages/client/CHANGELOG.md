<!-- cspell:ignore broadcasthex -->
# Changelog

## Unreleased

- Update the fixed java-tron node-info response baseline to `4.8.2.3`/`18830`. Append `getAllowOptimizeTvmStorage = 1` for the local full-slot addressing profile; legacy P99-off aliases and Java storage migration remain unsupported, and P99-on differential validation is pending. Report `getAllowTvmBlob` from Proposal 89 rather than always claiming it is enabled. Execution `forkVersion` and TVMJS product identity remain separate from the reference-version label.
- Preserve the signed protobuf bytes of `SmartContract.name` from `wallet/broadcasthex`. From fork 4.8.2.2 apply the 32-byte limit to those bytes; earlier forks use the Java UTF-8 decode/re-encode length. Avoid TronWeb's malformed-string projection dropping bytes or consuming adjacent fields. Contract/account queries use Java-style replacement decoding; transaction IDs, signatures and stored raw data keep their original bytes. Cover invalid UTF-8, duplicate name fields, pending replay and failed-block retry against source-derived expectations; live Java differential validation is pending.
- Store wallet permission updates in the root-bound `Account` consumed by 0x0a, with exact int64 thresholds/weights. Wallet queries, pending execution, rollback, deployment copies and historical trace now read the same permission state. Normal account creation stores owner/active defaults; bare contracts retain no active permission. Genesis permissions now contribute to the state root and derived local chain ID, so newly created nodes may have a different chain ID for the same allocation. Pin `@tvmjs/util@1.3.0`; the unsigned transaction builder retains its safe-integer signing limit.
- Prepare `1.1.0` with exact dependencies on `@tvmjs/common@1.3.0`, `@tvmjs/statemanager@1.3.0`, `@tvmjs/tvm@1.3.0` and `@tvmjs/vm@1.2.1`. Publish these dependencies before the client; the registry's existing statemanager `1.2.0` does not provide the `adoptState()` API used to publish successful deployments.
- Pin `@tvmjs/block@1.2.1`; the updated dependency chain selects `@tvmjs/mpt@1.0.3` and `@tvmjs/binarytree@1.2.1` instead of the previously published implementations.
- Preserve complete opcode and memory traces by default, subject to a 32 MiB estimated allocation budget. `runtime.maxTraceBytes` must be a safe integer of at least 64 KiB; invalid startup settings are rejected. Exceeding the budget aborts isolated replay and returns `trace size limit exceeded` (`-32000`) without partial data. A positive `limit` explicitly limits captured steps; `0` means unlimited steps within the budget.
- Add `runtime.common.forkVersion` (default `'4.8.2.3'`), passed to every execution Common. Report java-tron whole-transaction rejections as `OUT_OF_TIME` with their exact runtime error text and the full energy limit billed. A deploy whose `new_contract` carries a non-empty `code_hash` or `trx_hash` fails this way from 4.8.2.2, in block execution and trace replay alike; `wallet/broadcasthex` keeps both fields when decoding the protobuf.
- Validate trace options and normalize duration units/defaults once at the shared API boundary, covering direct, provider and HTTP calls. Invalid options return `-32602`.
- Apply Proposal 96 consistently to MODEXP, P256VERIFY and CLZ in constant calls, estimation, mining and trace replay. The default client configuration already enables Proposal 96, so MODEXP pricing/length limits and P256 availability now follow the supported Osaka subset; explicit proposal overrides retain the legacy MODEXP path.
- Accept Proposal 89 through `runtime.common.activatedProposals` for zero-valued BLOBHASH/BLOBBASEFEE compatibility instructions, with matching Energy and results across constant calls, estimation, mining and trace. The default remains proposals 65/96; include all desired IDs when overriding the list.

- Reject chain parameters outside JavaScript's safe integer range during node creation and CLI configuration loading, preventing silently rounded fees and resource limits.
- Preserve the previous mining interval and scheduled tick when switching to instant mining fails. Keep earlier committed blocks and queued transactions retryable, and report their IDs through `BlockTimeChangeError` and JSON-RPC error data.

## 1.0.0

- Add a local TRON development node with deterministic accounts, mining and chain controls, a `/wallet/*` HTTP API, and programmatic `TronNode` / `TronProvider` interfaces.
- Support contract execution, transaction broadcasts, TRC-10 assets, permissions, staking, resource accounting, and development tracing on the TVMJS execution stack.
- Build on `@tvmjs/*` 1.2.0 with the TRON-only execution profile and Energy schedule. Enable Proposal 65, CLZ (EIP-7939), and Proposal 96 by default; EIP-7951/P256 verification is unavailable.
- Match protobuf last-value semantics for duplicate AssetIssue fields and decode binary `UnfreezeAssetContract` transactions locally when TronWeb cannot.
- Roll back development writes, generated accounts, and clock advances when their implicit block fails.
- Isolate `/admin` and `/tre` from browser cross-origin requests, require POST for state-changing administration routes, and cap mnemonic-derived account batches at 100.
