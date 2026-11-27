/**
 * Read-only release preparation check since the merge base with master (or a supplied Git ref).
 * Includes committed, staged, unstaged and untracked source changes. Checks
 * workspace pins, lockfile metadata and README version headings; registry
 * availability remains a release check. Usage: npm run release:check -- [baseline]
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

interface Manifest {
  name: string
  version: string
  private?: boolean
  bin?: string | Record<string, string>
  main?: string
  module?: string
  types?: string
  exports?: unknown
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

const root = fileURLToPath(new URL('..', import.meta.url))
const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
const baseline = process.argv[2] ?? 'master'
let baselineCommit: string
try {
  baselineCommit = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${baseline}^{commit}`)
} catch {
  console.error(`Baseline "${baseline}" is not a valid Git commit reference.`)
  process.exit(1)
}
const changeBase = git('merge-base', baselineCommit, 'HEAD')
const readJSON = (path: string) => JSON.parse(readFileSync(resolve(root, path), 'utf8'))
const lock = readJSON('package-lock.json') as { packages: Record<string, Manifest> }
const packages = readdirSync(resolve(root, 'packages'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .filter((entry) => existsSync(resolve(root, 'packages', entry.name, 'package.json')))
  .map((entry) => ({
    dir: entry.name,
    manifest: readJSON(`packages/${entry.name}/package.json`) as Manifest,
  }))
const versions = new Map(packages.map(({ manifest }) => [manifest.name, manifest.version]))
const changedFiles = [
  ...git('diff', '--no-renames', '--name-only', '-z', changeBase, '--', 'packages').split('\0'),
  ...git('ls-files', '-z', '--others', '--exclude-standard', '--', 'packages').split('\0'),
]
const sourceChanges = new Set(
  changedFiles.map((path) => /^packages\/([^/]+)\/(?:src|bin)\//.exec(path)?.[1]).filter(Boolean),
)
const runtimeSections = ['dependencies', 'optionalDependencies', 'peerDependencies'] as const
const sections = [...runtimeSections, 'devDependencies'] as const
const errors: string[] = []
const releases: string[] = []

for (const { dir, manifest } of packages) {
  const locked = lock.packages[`packages/${dir}`]
  if (locked?.version !== manifest.version)
    errors.push(`${manifest.name}: lockfile version mismatch`)
  for (const section of sections) {
    if (!isDeepStrictEqual(locked?.[section], manifest[section])) {
      errors.push(`${manifest.name}: lockfile ${section} mismatch`)
    }
    for (const [name, version] of Object.entries(manifest[section] ?? {})) {
      const local = versions.get(name)
      if (local !== undefined && version !== local) {
        errors.push(`${manifest.name}: ${section}.${name} is ${version}, workspace is ${local}`)
      }
    }
  }

  if (manifest.private) continue
  const readmePath = resolve(root, 'packages', dir, 'README.md')
  if (existsSync(readmePath)) {
    const markdown = readFileSync(readmePath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const heading = markdown.match(/^#[ \t]+[^\r\n]+/m)?.[0] ?? ''
    const shown = /`(\d+\.\d+\.\d+[^`]*)`/.exec(heading)?.[1]
    if (shown !== undefined && shown !== manifest.version) {
      errors.push(`${manifest.name}: README heading shows ${shown}, package is ${manifest.version}`)
    }
  }
  const manifestPath = `packages/${dir}/package.json`
  const existed = git('ls-tree', '--name-only', changeBase, '--', manifestPath) !== ''
  const previous = existed
    ? (JSON.parse(git('show', `${changeBase}:${manifestPath}`)) as Manifest)
    : undefined
  const sourceChanged = sourceChanges.has(dir)
  // Conditional export priority follows the property order in the manifest.
  const entryPointsChanged =
    previous !== undefined &&
    (!isDeepStrictEqual(previous.bin, manifest.bin) ||
      previous.main !== manifest.main ||
      previous.module !== manifest.module ||
      previous.types !== manifest.types ||
      JSON.stringify(previous.exports) !== JSON.stringify(manifest.exports))
  const dependenciesChanged =
    previous !== undefined &&
    runtimeSections.some((section) => !isDeepStrictEqual(previous[section], manifest[section]))
  const needsRelease = sourceChanged || dependenciesChanged || entryPointsChanged
  if (previous && needsRelease && previous.version === manifest.version) {
    errors.push(
      `${manifest.name}: source, package entry points or runtime dependencies changed since the common ancestor with ${baseline}, but version is still ${manifest.version}`,
    )
  }
  if (!previous || previous.version !== manifest.version) {
    releases.push(
      `${manifest.name}: ${previous?.version ?? '(new)'} -> ${manifest.version} (${sourceChanged ? 'source changes' : entryPointsChanged ? 'entry point changes' : 'dependency update'})`,
    )
  }
}

for (const release of releases) console.log(release)
if (errors.length > 0) {
  for (const error of errors) console.error(error)
  process.exitCode = 1
} else {
  console.log(
    `Release version checks passed against ${baseline}: ${releases.length} packages, ${packages.length} workspace manifests.`,
  )
}
