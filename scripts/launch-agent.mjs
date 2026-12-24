// Optional: keeps the installed app's host running after Glyph OS quits, and starts it at login.
// usage: node scripts/launch-agent.mjs print|install|uninstall|status [path-to-app]
// `print` only shows the plist. Run install again after replacing the app, so the new host loads.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'

const [action, appPath = '/Applications/Glyph OS.app'] = process.argv.slice(2)
if (!['print', 'install', 'uninstall', 'status'].includes(action) || process.argv.length > 4) {
  console.error('usage: node scripts/launch-agent.mjs print|install|uninstall|status [path-to-app]')
  process.exit(2)
}
if (process.platform !== 'darwin' || process.getuid() === 0) throw Error('Run this on the Mac as its user, without sudo.')

const label = 'local.glyph.os.host'
const domain = `gui/${userInfo().uid}`
const service = `${domain}/${label}`
const agents = join(homedir(), 'Library/LaunchAgents')
const plist = join(agents, `${label}.plist`)
// The host enables live accounts only for this exact path.
const data = join(homedir(), 'Library/Application Support/local.glyph.os')
const program = join(resolve(appPath), 'Contents/MacOS/glyph-os')

const text = value => `<string>${value.replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`)}</string>`
const contents = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${text(label)}
  <key>ProgramArguments</key><array>${text(program)}<string>--agent</string>${text(data)}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key>${text(join(data, 'launch-agent.log'))}
</dict>
</plist>
`

const loaded = () => spawnSync('/bin/launchctl', ['print', service], { stdio: 'ignore' }).status === 0

async function unload() {
  if (!loaded()) return
  execFileSync('/bin/launchctl', ['bootout', service], { stdio: 'inherit' })
  // Bootout can return before the host has closed its database.
  for (let tries = 0; loaded(); tries++) {
    if (tries === 100) throw Error('The background host did not stop.')
    await setTimeout(250)
  }
}

if (action === 'print') {
  process.stdout.write(contents)
} else if (action === 'status') {
  console.log(`${existsSync(plist) ? 'installed' : 'not installed'}, ${loaded() ? 'loaded' : 'not loaded'}`)
} else if (action === 'uninstall') {
  await unload()
  rmSync(plist, { force: true })
  console.log('Removed. Glyph OS runs its own host again the next time it opens. Your data is unchanged.')
} else {
  // An app from before this feature would open a window instead of running the host.
  if (spawnSync('/usr/bin/grep', ['-q', 'GLYPH_READY_FILE', program]).status !== 0
    || spawnSync('/usr/bin/grep', ['-q', 'GLYPH_READY_FILE', join(resolve(appPath), 'Contents/Resources/host/main.ts')]).status !== 0) {
    throw Error(`No Glyph OS app with background support at ${resolve(appPath)}`)
  }
  await unload()
  mkdirSync(data, { recursive: true, mode: 0o700 })
  mkdirSync(agents, { recursive: true })
  writeFileSync(`${plist}.new`, contents)
  chmodSync(`${plist}.new`, 0o644)
  renameSync(`${plist}.new`, plist)
  execFileSync('/bin/launchctl', ['bootstrap', domain, plist], { stdio: 'inherit' })
  console.log('Installed. If Glyph OS is open, quit and reopen it to use the background host.')
}
