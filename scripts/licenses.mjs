import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const allowed = new Set([
  '0BSD', 'MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'Unlicense',
  'BlueOak-1.0.0', 'Python-2.0', 'Unicode-3.0', 'Zlib', 'Apache-2.0 WITH LLVM-exception',
  '(MIT OR CC0-1.0)', '(MIT OR Apache-2.0)', '(BSD-3-Clause OR GPL-2.0)',
  'BSD-3-Clause AND MIT', 'Apache-2.0 AND MIT', '(MIT OR Apache-2.0) AND Unicode-3.0',
  'MIT OR Apache-2.0 OR LGPL-2.1-or-later', 'CC0-1.0 OR MIT-0 OR Apache-2.0',
])

function review(group, name, version, license, errors) {
  const id = name + '@' + version
  if (allowed.has(license)) return
  if (group === 'Rust' && license && license.split(/ OR |\s*\/\s*/).every(x => allowed.has(x))) return
  if (license === 'CC-BY-4.0' && id === 'caniuse-lite@1.0.30001835') return
  if (license === 'MPL-2.0') {
    if (group === 'Rust' && ['cssparser@0.38.0','cssparser-macros@0.7.1','dtoa-short@0.3.5','option-ext@0.2.0','selectors@0.41.0'].includes(id)) return
    if (group === 'npm' && /^lightningcss(-[a-z0-9-]+)?$/.test(name) && version === '1.33.0') return
    if (group === 'Renderer' && /^(mediabunny|@mediabunny\/(aac|flac|mp3)-encoder)$/.test(name) && version === '1.64.0') return
  }
  if (group === 'Renderer' && version === '4.0.540') {
    if (!license && /^@remotion\/(media|compositor-(darwin-(arm64|x64)|linux-(arm64|x64)-(gnu|musl)|win32-x64-msvc))$/.test(name)) return
    if (/^(remotion|@remotion\/(bundler|player|renderer|web-renderer))$/.test(name) && license === 'SEE LICENSE IN LICENSE.md') return
    if (['@remotion/sdk','@remotion/studio-protocol'].includes(name) && license === 'Remotion License') return
  }
  errors.push(group + ' license review required for ' + id + ' (' + (license || 'undeclared') + ')')
}

export function checkLicenses(read, errors, rows = new Set()) {
  if (createHash('sha256').update(read('LICENSE').replaceAll('\r\n','\n')).digest('hex') !==
    'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30') errors.push('Restore the Apache 2.0 LICENSE')
  if (!read('desktop/Cargo.toml').includes('license = "Apache-2.0"')) errors.push('Missing desktop Apache-2.0 license')
  for (const [group, dir] of [['npm',''], ['Renderer','scripts/remotion/']]) {
    const manifest = JSON.parse(read(dir + 'package.json'))
    const { packages } = JSON.parse(read(dir + 'package-lock.json'))
    if (!dir && [packages[''],manifest].some(p => p.license !== 'Apache-2.0')) errors.push('Missing npm Apache-2.0 license')
    for (const key of ['dependencies','devDependencies','optionalDependencies']) {
      if (!isDeepStrictEqual(manifest[key], packages[''][key])) errors.push(dir + 'package-lock.json needs updating')
    }
    for (const [path, p] of Object.entries(packages)) {
      if (!path) continue
      const name = p.name || path.split('node_modules/').pop()
      review(group, name, p.version, p.license, errors)
      rows.add([group,name,p.version,p.license || 'UNDECLARED - optional only','https://www.npmjs.com/package/' + name + '/v/' + p.version].join('\t'))
    }
  }
  const paseo = read('scripts/setup-paseo.mjs')
  for (const name of ['client','server']) {
    if (!paseo.includes("'@getpaseo/" + name + "@0.22.4'")) errors.push('Review Paseo ' + name + ' license on upgrade')
  }
  if (!/^VERSION = '1\.1\.0'$/m.test(read('scripts/brain.py'))) errors.push('Review Basic Memory license on upgrade')
}

// Collect installed notices without executing dependency code or following symlinks.
function collect(notices, label, dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^(licen[cs]e|copying|notice|copyright)([.-].*)?$/i.test(entry.name)) continue
    const text = readFileSync(join(dir,entry.name),'utf8').trim()
    const owners = notices.get(text) ?? new Set()
    owners.add(label)
    notices.set(text, owners)
  }
}

if (import.meta.main) {
  const errors = [], rows = new Set()
  checkLicenses(path => readFileSync(path,'utf8'), errors, rows)
  const notices = new Map()
  for (const [path, p] of Object.entries(JSON.parse(readFileSync('package-lock.json')).packages)) {
    if (!path || p.dev) continue
    try {
      collect(notices, path.split('node_modules/').pop() + '@' + p.version, path)
    } catch (error) {
      if (error.code !== 'ENOENT' || !p.optional) throw error
    }
  }
  const metadata = execFileSync('cargo', ['metadata','--locked','--format-version','1','--manifest-path','desktop/Cargo.toml'], {maxBuffer: 64 << 20})
  for (const p of JSON.parse(metadata).packages) {
    if (!p.source && p.name === 'glyph-os') continue
    collect(notices, p.name + '@' + p.version, dirname(p.manifest_path))
    review('Rust', p.name, p.version, p.license, errors)
    rows.add(['Rust',p.name,p.version,p.license || 'UNDECLARED',p.repository || 'https://crates.io/crates/' + p.name].join('\t'))
  }
  mkdirSync('dist',{recursive:true})
  writeFileSync('dist/third-party-notices.txt', Array.from(notices, ([body, owners]) =>
    [...owners].sort().join(', ') + '\n\n' + body).sort().join('\n\n--------\n\n') + '\n')
  writeFileSync('dist/third-party.tsv', ['Group\tPackage\tVersion\tDeclared license\tSource', ...Array.from(rows).sort(),
    'External\tPaseo client and server\t0.22.4\tApache-2.0\thttps://github.com/getpaseo/paseo',
    'External\tBasic Memory\t1.1.0\tAGPL-3.0-or-later\thttps://github.com/basicmachines-co/basic-memory',
    'External\tFFmpeg and FFprobe\tuser installed\tDepends on build\thttps://ffmpeg.org/legal.html',
    'External\tfaster-whisper\tuser installed\tMIT\thttps://github.com/SYSTRAN/faster-whisper',''].join('\n'))
  console.log('Wrote dist/third-party.tsv. Review undeclared renderer components before redistribution.')
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1 }
}
