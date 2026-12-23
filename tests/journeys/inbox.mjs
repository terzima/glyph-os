import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

async function startHost(t) {
  const data = await mkdtemp(join(tmpdir(), 'glyph-journey-'))
  const child = spawn(process.execPath, ['host/main.ts', data, resolve('dist/web')], {
    stdio: ['ignore', 'pipe', 'inherit']
  })
  const closed = once(child, 'close')
  t.after(async () => {
    child.kill('SIGTERM')
    await closed
    await rm(data, { recursive: true, force: true })
  })
  const lines = createInterface({ input: child.stdout })
  const [url] = await Promise.race([
    once(lines, 'line', { signal: AbortSignal.timeout(10000) }),
    closed.then(() => { throw Error('Local host exited before startup') })
  ])
  const { origin, hash } = new URL(url)
  const headers = { Authorization: 'Bearer ' + new URLSearchParams(hash.slice(1)).get('token') }
  const state = async () => {
    const response = await fetch(origin + '/api/state', { headers })
    assert.equal(response.status, 200)
    return response.json()
  }
  assert.equal((await fetch(origin + '/api/state')).ok, false)
  return { url, state }
}

async function openClient(browser, url, viewport) {
  const page = await browser.newPage({ viewport })
  page.setDefaultTimeout(8000)
  const origin = new URL(url).origin
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin !== origin) return route.abort()
    return route.continue()
  })
  await page.goto(url)
  return page
}

async function loseFirstPromotionReply(page) {
  const ids = []
  await page.route('**/api/command', async route => {
    const command = route.request().postDataJSON()
    if (command.type !== 'promote') return route.fallback()
    ids.push(command.id)
    if (ids.length > 1) return route.fallback()
    const response = await route.fetch()
    assert.equal(response.ok(), true)
    await route.abort('failed')
  })
  return ids
}

test('J01 / J02: one project across two clients after a lost reply', {timeout: 45000}, async t => {
  const {url, state} = await startHost(t)
  const browser = await chromium.launch({channel: 'chrome'})
  t.after(() => browser.close())
  const desktop = await openClient(browser, url, {width: 1280, height: 800})
  const phone = await openClient(browser, url, {width: 390, height: 844})
  const ui = id => desktop.getByTestId(id)
  await phone.getByTestId('agent-doug').waitFor()
  await ui('agent-doug').click()
  const composer = ui('composer')
  const text = 'Make a launch brief'
  await composer.fill(text)
  await composer.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })
  assert.equal(await composer.inputValue(), text, 'IME confirmation must not send')
  await ui('send').click()
  const bubble = desktop.locator('[data-testid^="message-"]').filter({hasText: text}).first()
  const promote = bubble.locator('[data-testid^="promote-"]')
  await promote.click()
  await ui('promote-decline').click()
  assert.equal((await state()).threads.filter(t => t.kind === 'project').length, 0)
  const ids = await loseFirstPromotionReply(desktop)
  await promote.click()
  await ui('project-title').fill('Launch')
  await ui('promote-accept').click()
  const link = phone.locator('[data-testid^="project-"]').first()
  await link.click()
  await phone.getByTestId('messages').getByText(text, {exact: true}).waitFor()
  await ui('promote-sheet').waitFor({state:'hidden'})
  const snapshot = await state()
  const projects = snapshot.threads.filter(t => t.kind === 'project')
  assert.equal(projects.length, 1)
  assert.equal(projects[0].title, 'Launch')
  assert.ok(ids.length >= 2 && new Set(ids).size === 1)
  assert.deepEqual(snapshot.messages.filter(m => m.threadId === projects[0].id).map(m=>m.text), [text])
  await ui('close-tab-' + projects[0].id).click()
  await ui('project-' + projects[0].id).click()
  await composer.fill('Draft for the team')
  await composer.evaluate(el => el.setSelectionRange(5, 5))
  await desktop.setViewportSize({width: 390, height: 844})
  await desktop.setViewportSize({width: 1280, height: 800})
  assert.equal(await composer.evaluate(el => el.selectionStart), 5)
  await phone.waitForFunction(() => document.querySelector('[data-testid=composer]')?.value === 'Draft for the team')
  await desktop.reload()
  await ui('project-' + projects[0].id).click()
  assert.equal(await composer.inputValue(), 'Draft for the team')
})
