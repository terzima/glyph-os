import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

async function startHost(t, accounts = false) {
  const home = await mkdtemp(join(tmpdir(), 'glyph-journey-'))
  const data = accounts ? join(home, 'Library/Application Support/local.glyph.os') : home
  if (accounts) {
    const bin = join(home, '.local/bin')
    await mkdir(bin, { recursive: true })
    await mkdir(join(home, '.codex'))
    await writeFile(join(home, '.codex/models_cache.json'), JSON.stringify({models: [
      {slug: 'gpt-6.3-astra', visibility: 'list'}, {slug: 'hidden', visibility: 'hide'},
    ]}))
    for (const name of ['claude','agy','codex']) {
      await writeFile(join(bin, name), `#!${process.execPath}
const fs = require('node:fs')
if (process.argv[2] === 'auth') console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',subscriptionType:'max'}))
else if (process.argv[2] === 'login') console.log('Logged in using ChatGPT')
else if (process.argv[2] === 'exec') {
  fs.writeFileSync(process.env.HOME + '/model', process.argv[process.argv.indexOf('--model') + 1])
  const prompt = fs.readFileSync(0, 'utf8')
  fs.writeFileSync(process.env.HOME + '/prompt', prompt)
  const text = prompt.includes('Plan a first cut') ? JSON.stringify({aspect:'vertical',clips:[{source:1,start:0,end:0.5}]})
    : prompt.includes('Read this brief') ? prompt.includes('New question') ? 'Third reply' : 'Brief reply' : 'Synthetic CLI reply'
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:42,cached_input_tokens:10,output_tokens:6}}))
} else process.exit(1)
`, { mode: 0o700 })
    }
  }
  const child = spawn(process.execPath, ['host/main.ts', data, resolve('dist/web')], {
    env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'inherit']
  })
  const closed = once(child, 'close')
  t.after(async () => {
    child.kill('SIGTERM')
    await closed
    await rm(home, { recursive: true, force: true })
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
  return { url, state, home }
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
  await bubble.waitFor()
  assert.equal(await bubble.locator('[data-testid^="promote-"]').count(), 0)
  const promote = ui('start-project')
  await promote.click()
  await ui('promote-decline').click()
  assert.equal((await state()).threads.filter(t => t.kind === 'project').length, 0)
  const ids = await loseFirstPromotionReply(desktop)
  await promote.click()
  assert.equal(await ui('project-brief').inputValue(), text)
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

test('J01 / J02: review the exact handoff to a signed-in CLI', { timeout: 30000 }, async t => {
  const { url, home, state } = await startHost(t, true)
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await openClient(browser, url, { width: 1280, height: 800 })
  const ui = id => page.getByTestId(id)
  await ui('agent-doug').click()
  await ui('header-avatar').click()
  await ui('agent-tab-instructions').click()
  await ui('agent-instructions').fill('Write in plain English.')
  await ui('agent-save').click()
  await ui('agent-sheet').waitFor({ state: 'hidden' })
  assert.equal(await readFile(join(home, 'Glyph OS/Agents/doug/AGENTS.md'), 'utf8'), 'Write in plain English.')
  await ui('composer').fill('Private demo')
  await ui('send').click()
  await ui('start-project').click()
  await ui('project-brief').fill('Only the selected campaign')
  await ui('promote-accept').click()
  await ui('promote-sheet').waitFor({ state: 'hidden' })
  await ui('model-picker').click()
  await ui('models-codex').click()
  await ui('choose-gpt-6.3-astra').click()
  await ui('composer').fill('Give me a headline')
  await ui('context').click()
  const preview = await ui('review-send').innerText()
  assert.match(preview, /Only the selected campaign/)
  assert.match(preview, /Write in plain English/)
  assert.doesNotMatch(preview, /Private demo/)
  await assert.rejects(readFile(join(home, 'prompt')), { code: 'ENOENT' })
  const liveRequest = page.waitForRequest(req => req.url().endsWith('/api/command') && req.postDataJSON().type === 'send')
  await ui('send-live').click()
  const command = (await liveRequest).postDataJSON()
  await page.getByText('Synthetic CLI reply', { exact: true }).first().waitFor()
  const prompt = await readFile(join(home, 'prompt'), 'utf8')
  assert.ok(preview.includes(prompt))
  assert.equal((await state()).messages.find(m => m.text === 'Synthetic CLI reply').result.inputTokens, 42)

  assert.equal(await readFile(join(home, 'model'), 'utf8'), 'gpt-6.3-astra')
  assert.equal((await state()).messages.find(m => m.text === 'Synthetic CLI reply').result.apiUsd, 0.0005)
  await ui('project-files').click()
  await ui('file-save-reply').click()
  await page.locator('[data-testid^="file-reply-"]').first().click()
  await ui('file-name').fill('Script')
  await ui('file-save').click()
  await ui('inspect-Script.md').click()
  assert.match(await ui('file-preview').innerText(), /Synthetic CLI reply/)
  await ui('file-insert').click()
  assert.match(await ui('composer').inputValue(), /Script.md/)
  await ui('composer').fill('')

  // Simulate an older client quitting with one lost receipt and one undelivered request.
  const requests = []
  page.on('request', req => {
    if (req.url().endsWith('/api/command')) requests.push(req.postDataJSON())
  })
  await page.evaluate(command => {
    for (const item of [command, { ...command, id: 'never-arrived', text: 'Review again' }]) {
      localStorage.setItem('glyph.outbox.' + item.id, JSON.stringify({ command: item, createdAt: item.id === command.id ? 1 : 2 }))
    }
  }, command)
  await page.reload()
  await ui('project-' + command.threadId).click()
  await page.waitForFunction(() => document.querySelector('[data-testid=composer]')?.value === 'Review again')
  assert.equal(requests.filter(r => r.type === 'send').length, 0)
  assert.deepEqual(requests.filter(r => r.type === 'recover').map(r => r.id), [command.id, 'never-arrived'])
  assert.equal((await state()).messages.filter(m => m.text === command.text).length, 1)
  await ui('model-picker').click()
  assert.match(await ui('usage').innerText(), /48 tokens/)
  await ui('choose-codex').click()
  await ui('context').click()
  assert.match(await ui('review-prompt').innerText(), /Synthetic CLI reply/)
  await ui('history-fresh').click()
  assert.doesNotMatch(await ui('review-prompt').innerText(), /Synthetic CLI reply/)
  await ui('sheet-close').click()
  await ui('model-picker').click()
  await ui('models-claude').click()
  await ui('choose-claude-sonnet-5-6').click()
  await ui('context').click()
  assert.doesNotMatch(await ui('review-prompt').innerText(), /Synthetic CLI reply/)
  await ui('history-all').click()
  assert.match(await ui('review-prompt').innerText(), /Synthetic CLI reply/)
  assert.doesNotMatch(await ui('review-prompt').innerText(), /Private demo/)
  await ui('sheet-close').click()
  await ui('model-picker').click()
  await ui('models-codex').click()
  await ui('choose-gpt-6.3-astra').click()
  await ui('open-library').click()
  await ui('library-input').setInputFiles({ name: 'Brief.md', mimeType: 'text/plain', buffer: Buffer.from('Saffron test brief') })
  await ui('library-tool-read').click()
  await ui('library-file-Brief.md').click()
  await ui('library-use').click()
  await ui('composer').fill('Read this brief')
  await ui('send').click()
  await page.getByText('Brief reply', { exact: true }).first().waitFor()
  assert.match(await readFile(join(home, 'prompt'), 'utf8'), /Saffron test brief/)
  await ui('composer').fill('New question')
  await ui('send').click()
  await page.getByText('Third reply', { exact: true }).first().waitFor()
  assert.doesNotMatch(await readFile(join(home, 'prompt'), 'utf8'), /Saffron test brief/)

  await ui('open-library').click()
  await ui('library-tool-read').click()
  await ui('library-file-Brief.md').click()
  await ui('library-use').click()
  const before = await readFile(join(home, 'prompt'), 'utf8')
  await writeFile(join(home, 'Glyph OS', 'Library', 'Brief.md'), 'Replacement contents')
  await ui('composer').fill('Read this again')
  await ui('send').click()
  await page.getByText(/Your files changed/).first().waitFor()
  assert.equal(await readFile(join(home, 'prompt'), 'utf8'), before)
})


test('J02: a DM can turn a local clip into a portable draft', { timeout: 30000 }, async t => {
  const { url, home, state } = await startHost(t, true)
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await openClient(browser, url, { width: 1280, height: 800 })
  const ui = id => page.getByTestId(id)
  await ui('agent-lola').click()
  await ui('model-picker').click()
  await ui('models-codex').click()
  await ui('choose-gpt-6.3-astra').click()
  await ui('open-library').click()
  const folder = await ui('library-folder').innerText()
  assert.equal(folder, join(await realpath(home), 'Glyph OS', 'Library'))
  const source = join(folder, 'Take one.mp4')
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=yellow:s=160x120:r=30:d=1','-c:v','libx264',source])
  const original = await readFile(source)
  await ui('library-refresh').click()
  await ui('library-tool-cut').click()
  await ui('library-file-Take one.mp4').click()
  await ui('library-use').click()
  await ui('composer').fill('Keep the first half second')
  await ui('send').click()
  await ui('show-artifact').waitFor()
  const { result } = (await state()).messages.at(-1)
  const output = join(folder, result.artifact.name)
  assert.deepEqual(await readFile(source), original)
  assert.ok((await readFile(output)).length > 0)
  assert.equal(JSON.parse(await readFile(output.replace(/\.mp4$/, '.json'), 'utf8')).clips[0].file, 'Take one.mp4')
  assert.doesNotMatch(await readFile(join(home, 'prompt'), 'utf8'), /Take one|Glyph OS\/Library/)
})
