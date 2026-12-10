import { bytesToHex, equalsBytes } from '@tvmjs/util'

import { BranchMPTNode } from '../node/branch.ts'
import { ExtensionMPTNode } from '../node/extension.ts'

import type { MerklePatriciaTrie } from '../mpt.ts'
import type { MPTNode, NodeReferenceOrRawMPTNode } from '../types.ts'

export type NodeFilter = (node: MPTNode, key: number[]) => Promise<boolean>
export type OnFound = (node: MPTNode, key: number[]) => Promise<any>

/**
 * Walk MerklePatriciaTrie via async generator
 * @param nodeHash - The root key to walk on.
 * @param currentKey - The current (partial) key.
 * @param onFound - Called on every node found (before filter)
 * @param filter - Filter nodes yielded by the generator.
 * @param visited - Nodes on the current path, for cycle detection
 * @returns AsyncIterable<{ node: MPTNode; currentKey: number[] }>
 * Iterate through nodes with
 * `for await (const { node, currentKey } of trie._walkTrie(root)) { ... }`
 */
export async function* _walkTrie(
  this: MerklePatriciaTrie,
  nodeHash: NodeReferenceOrRawMPTNode,
  currentKey: number[] = [],
  onFound: OnFound = async (_trieNode: MPTNode, _key: number[]) => {},
  filter: NodeFilter = async (_trieNode: MPTNode, _key: number[]) => true,
  visited: Set<string> = new Set<string>(),
): AsyncIterable<{ node: MPTNode; currentKey: number[] }> {
  if (nodeHash instanceof Uint8Array && equalsBytes(nodeHash, this.EMPTY_TRIE_ROOT)) {
    return
  }
  try {
    const node = await this.lookupNode(nodeHash)
    if (node === undefined) return
    const nodeId = bytesToHex(this.hash(node.serialize()))
    if (visited.has(nodeId)) return
    visited.add(nodeId)
    try {
      await onFound(node, currentKey)
      if (await filter(node, currentKey)) {
        yield { node, currentKey }
      }
      if (node instanceof BranchMPTNode) {
        for (const [nibble, childNode] of node.getChildren()) {
          const nextKey = [...currentKey, nibble]
          yield* _walkTrie.bind(this)(childNode, nextKey, onFound, filter, visited)
        }
      } else if (node instanceof ExtensionMPTNode) {
        const childNode = node.value()
        const nextKey = [...currentKey, ...node._nibbles]
        yield* _walkTrie.bind(this)(childNode, nextKey, onFound, filter, visited)
      }
    } finally {
      // Identical subtrees may legitimately occur under different key prefixes.
      visited.delete(nodeId)
    }
  } catch {
    return
  }
}
