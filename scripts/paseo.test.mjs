// Runs the launcher in a throwaway home with a stand-in for the Paseo supervisor and daemon.
import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const supervisor = `
import { spawn } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
process.title = 'Paseo Supervisor'
writeFileSync('paseo.pid', JSON.stringify({pid: process.pid}))
const daemon = spawn(process.execPath, ['-e', "process.title = 'Paseo Daemon'; setInterval(() => {}, 1000)"], {detached: true, stdio: 'ignore'})
writeFileSync('worker-owner-endpoint.json', JSON.stringify({pid: daemon.pid}))
appendFileSync('starts', process.pid + ' ' + daemon.pid + '\\n')
process.on('SIGTERM', () => { daemon.kill('SIGKILL'); daemon.on('exit', () => process.exit(0)) })
`

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'glyph paseo '))
  const root = join(home, '.local/share/glyph-os/paseo')
  const service = join(root, 'service')
  const binding = join(root, 'connection.json')
  const config = join(service, 'config.json')
  mkdirSync(service, {recursive: true})
  for (const name of ['client', 'server']) {
    mkdirSync(join(root, 'node_modules/@getpaseo', name), {recursive: true})
    writeFileSync(join(root, 'node_modules/@getpaseo', name, 'package.json'), '{"version":"0.22.4","type":"module"}')
  }
  mkdirSync(join(root, 'node_modules/@getpaseo/server/dist/scripts'), {recursive: true})
  writeFileSync(join(root, 'node_modules/@getpaseo/server/dist/scripts/supervisor-entrypoint.js'), supervisor)
  const launchers = []
  const starts = () => existsSync(join(service, 'starts'))
    ? readFileSync(join(service, 'starts'), 'utf8').trim().split('\n').map(line => line.split(' ').map(Number)) : []
  t.after(() => {
    for (const child of launchers) kill(child.pid)
    for (const pid of starts().flat()) kill(pid)
    rmSync(home, {recursive: true, force: true})
  })
  const launch = () => {
    const child = fork(new URL('./paseo.mjs', import.meta.url), [], {env: {...process.env, HOME: home}, stdio: ['ignore', 'ignore', 'ignore', 'ipc']})
    launchers.push(child)
    return child
  }
  return {home, root, service, binding, config, starts, launch}
}
const kill = pid => { try { process.kill(pid, 'SIGKILL') } catch {} }
async function until(check, what) {
  for (let tries = 0; !check(); tries++) {
    if (tries === 200) assert.fail(`timed out: ${what}`)
    await sleep(50)
  }
}
const stop = async child => {
  const exited = once(child, 'exit')
  child.disconnect()
  await exited
}
const opts = {skip: process.platform !== 'darwin'}

test('a relaunch after a killed host waits for the old daemon, then replaces its files', opts, async t => {
  const s = setup(t)
  const first = s.launch()
  await until(() => s.starts().length === 1, 'first start')
  const old = readFileSync(s.binding, 'utf8')
  const [supervisorPid, daemonPid] = s.starts()[0]
  // Quitting the app kills the host's process group. The daemon has its own.
  kill(first.pid)
  kill(supervisorPid)
  const second = s.launch()
  await sleep(1000)
  assert.equal(s.starts().length, 1)
  assert.equal(readFileSync(s.binding, 'utf8'), old)
  kill(daemonPid)
  await until(() => s.starts().length === 2, 'recovery')
  assert.notEqual(readFileSync(s.binding, 'utf8'), old)
  assert.equal(JSON.parse(readFileSync(s.config, 'utf8')).daemon.listen, '127.0.0.1:' + JSON.parse(readFileSync(s.binding, 'utf8')).port)
  await stop(second)
  assert(!existsSync(s.binding) && !existsSync(s.config))
})

test('concurrent launchers run one service, and losing only its launcher leaves it alone', opts, async t => {
  const s = setup(t)
  const all = [s.launch(), s.launch(), s.launch()]
  await until(() => s.starts().length === 1, 'start')
  await sleep(1000)
  assert.equal(s.starts().length, 1)
  const live = readFileSync(s.binding, 'utf8')
  const parent = Number(spawnSync('/bin/ps', ['-o', 'ppid=', '-p', String(s.starts()[0][0])], {encoding: 'utf8'}).stdout)
  kill(parent)
  await sleep(1000)
  assert.equal(s.starts().length, 1)
  assert.equal(readFileSync(s.binding, 'utf8'), live)
  // A waiting launcher still leaves with its host.
  const [waiting, next] = all.filter(child => child.pid !== parent)
  await stop(waiting)
  assert.equal(readFileSync(s.binding, 'utf8'), live)
  process.kill(s.starts()[0][0], 'SIGTERM')
  await until(() => s.starts().length === 2, 'takeover')
  await stop(next)
})

test('unrecognized files are kept and a reused process ID does not block recovery', opts, async t => {
  const s = setup(t)
  const custom = '{"version":1,"agents":{"custom":true}}'
  writeFileSync(s.config, custom)
  writeFileSync(s.binding, '{"port":')
  writeFileSync(join(s.service, 'paseo.pid'), JSON.stringify({pid: process.pid}))
  const child = s.launch()
  await until(() => s.starts().length === 1, 'start')
  const saved = (dir, name) => readdirSync(dir).filter(file => file.startsWith(name + '.saved-')).map(file => readFileSync(join(dir, file), 'utf8'))
  assert.deepEqual(saved(s.service, 'config.json'), [custom])
  assert.deepEqual(saved(s.root, 'connection.json'), ['{"port":'])
  // Settings changed while running also survive a normal stop.
  const edited = readFileSync(s.config, 'utf8').replace('"version":1', '"version":1,"extra":true')
  writeFileSync(s.config, edited)
  await stop(child)
  assert(!existsSync(s.config) && !existsSync(s.binding))
  assert.deepEqual(saved(s.service, 'config.json').sort(), [custom, edited].sort())
})

test('setup refuses a running service and recovers after a crash', opts, async t => {
  const s = setup(t)
  const bin = join(s.home, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\necho ran >> "$HOME/npm"\n')
  chmodSync(join(bin, 'npm'), 0o755)
  const install = () => spawnSync(process.execPath, [new URL('./setup-paseo.mjs', import.meta.url).pathname],
    {env: {...process.env, HOME: s.home, PATH: `${bin}:/usr/bin:/bin`}, encoding: 'utf8'})
  const child = s.launch()
  await until(() => s.starts().length === 1, 'start')
  const live = readFileSync(s.binding, 'utf8')
  const refused = install()
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /Stop the local Paseo service/)
  assert.equal(readFileSync(s.binding, 'utf8'), live)
  assert(!existsSync(join(s.home, 'npm')))
  const exited = once(child, 'exit')
  for (const pid of [child.pid, ...s.starts()[0]]) kill(pid)
  await exited
  await sleep(200)
  const done = install()
  assert.equal(done.status, 0, done.stderr)
  assert(existsSync(join(s.root, 'managed')) && !existsSync(s.binding) && !existsSync(s.config))
})
