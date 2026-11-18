/**
 * Read-only release preparation check against master (or a supplied Git ref).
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
  ...git('diff', '--name-only', baselineCommit, '--', 'packages').split('\n'),
  ...git('ls-files', '--others', '--exclude-standard', '--', 'packages').split('\n'),
]
const sourceChanges = new Set(
  changedFiles.map((path) => /^packages\/([^/]+)\/src\//.exec(path)?.[1]).filter(Boolean),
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
    const heading = readFileSync(readmePath, 'utf8').split('\n', 1)[0]
    const shown = /`(\d+\.\d+\.\d+[^`]*)`/.exec(heading)?.[1]
    if (shown !== undefined && shown !== manifest.version) {
      errors.push(`${manifest.name}: README heading shows ${shown}, package is ${manifest.version}`)
    }
  }
  const manifestPath = `packages/${dir}/package.json`
  const existed = git('ls-tree', '--name-only', baselineCommit, '--', manifestPath) !== ''
  const previous = existed
    ? (JSON.parse(git('show', `${baselineCommit}:${manifestPath}`)) as Manifest)
    : undefined
  const sourceChanged = sourceChanges.has(dir)
  const dependenciesChanged =
    previous !== undefined &&
    runtimeSections.some((section) => !isDeepStrictEqual(previous[section], manifest[section]))
  if (previous && (sourceChanged || dependenciesChanged) && previous.version === manifest.version) {
    errors.push(
      `${manifest.name}: source/runtime dependencies changed since ${baseline}, but version is still ${manifest.version}`,
    )
  }
  if (!previous || previous.version !== manifest.version) {
    releases.push(
      `${manifest.name}: ${previous?.version ?? '(new)'} -> ${manifest.version} (${sourceChanged ? 'source changes' : 'dependency update'})`,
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
