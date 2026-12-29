import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { dismissUpdate } from './dismiss-update.mjs'

// Only the test service starts at game point. For sweeps, use 7:10 or
// 9:10 so seat zero serves at game point even as the opening serve rotates.
const sweep = process.argv.includes('--sweep')
const setup = `
  import { Match } from './server/match.js'
  const ready = Match.prototype.ready
  Match.prototype.ready = function () {
    this.score = ${sweep} ? [this.first ? 9 : 7,10] : [10,10]
    ready.call(this)
    if (!${sweep}) this.score[this.active ^ 1] = 11
  }
  await import('./tools/preview-mobile.mjs')`
const folder = await mkdtemp(join(tmpdir(), 'rally-bp-'))
const service = spawn(process.execPath, ['--input-type=module', '-e', setup, '--', '--loopback'], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, RALLY_TEST_STATE: folder },
})
const pages = [],
  errors = []
let browser, url
const bestOf = process.argv.includes('--bo5') ? 5 : 3
const games = sweep ? (bestOf + 1) / 2 : bestOf
const shot = async (p, name) => {
  if (process.env.PREVIEW) await p.screenshot({ path: '.deploy/bp-' + name + '.png' })
}
const card = (id) => '[data-bp-id="' + id + '"]'
async function submit(p, id) {
  await p.click(card(id))
  await p.click('#bpConfirm')
}
try {
  const lines = createInterface({ input: service.stdout })
  for await (const line of lines)
    if (line.startsWith('http://')) {
      url = line
      break
    }
  assert.match(url, /^http:\/\/127\.0\.0\.1:/)
  browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--enable-unsafe-swiftshader',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  })
  for (const name of ['星河', '白鹭']) {
    const mobile = pages.length === 1
    const p = await browser.newPage({
      reducedMotion: 'reduce',
      hasTouch: mobile,
      isMobile: mobile,
      viewport: mobile ? { width: 568, height: 320 } : { width: 1120, height: 720 },
    })
    pages.push(p)
    p.setDefaultTimeout(24000)
    p.on('pageerror', (e) => errors.push(e.message))
    await p.goto(url)
    await dismissUpdate(p)
    await p.click('#homePvp')
    await p.fill('#playerName', name)
    await p.click('#register')
    await p.click('[data-best-of="' + bestOf + '"]')
    await shot(p, mobile ? 'mobile-entry' : 'entry')
  }
  const [a, b] = pages
  await a.click('#findRated')
  await a.waitForSelector('#queueTime')
  assert.match(await a.innerText('#roomStatus'), new RegExp('BO' + bestOf))
  await b.click('#findRated')
  let firstServer
  for (let round = 0; round < games; round++) {
    for (const p of pages) await p.waitForSelector('#bpDraft[data-stage=ban] button:enabled')
    if (!round) {
      await shot(a, 'ban')
      await shot(b, 'mobile-ban')
      for (const p of pages)
        assert.ok(
          await p
            .locator('#lobby')
            .evaluate((d) => d.scrollHeight <= d.clientHeight + 1 && d.scrollWidth <= d.clientWidth + 1),
        )
    }
    await submit(a, 'gojo')
    await a.waitForSelector('[data-state="我方禁用"]')
    assert.equal(await b.getAttribute(card('gojo'), 'data-state'), '')
    await submit(b, round === 0 ? 'gojo' : 'sukuna')
    for (const p of pages) {
      await p.waitForSelector('#bpDraft[data-stage=pick]')
      assert.equal(await p.locator('#bpGrid [data-state$="禁用"]').count(), round ? 2 : 1)
    }
    if (round === 0) {
      await a.click(card('fan'))
      await b.waitForSelector(card('fan') + '[data-state="对手预选"]')
      assert.ok(await b.isDisabled(card('fan')))
      await a.click(card('fan'))
      await b.waitForSelector(card('fan') + ':enabled')
      await a.click(card('liuge'))
      await b.waitForSelector(card('liuge') + '[data-state="对手预选"]')
      await a.click(card('ma'))
      await b.waitForSelector(card('ma') + '[data-state="对手预选"]')
      assert.ok(await b.isEnabled(card('liuge')))
      await shot(b, 'mobile-preview')
      await a.click('#bpConfirm')
      await b.waitForSelector(card('ma') + '[data-state="对手锁定"]')
      assert.ok(await b.isDisabled(card('ma')))
      await submit(b, 'fan')
    } else if (round === 1) {
      assert.ok(await a.isDisabled(card('ma')))
      assert.ok(await b.isDisabled(card('fan')))
      await a.click(card('fan'))
      await b.waitForSelector(card('fan') + '[data-state="对手预选"]')
      await b.click(card('ma'))
      await a.waitForSelector(card('ma') + '[data-state="对手预选"]')
      assert.equal(await a.getAttribute(card('fan'), 'data-state'), '我方预选')
      assert.equal(await b.getAttribute(card('ma'), 'data-state'), '我方预选')
      await shot(a, 'pick')
      await shot(b, 'mobile-pick')
      await a.click('#bpConfirm')
      await b.waitForSelector(card('fan') + '[data-state="对手锁定"]')
      await b.click('#bpConfirm')
    } else {
      for (const p of pages) assert.ok((await p.isDisabled(card('ma'))) && (await p.isDisabled(card('fan'))))
      const ids = [
        ['heart', 'waixie'],
        ['dazuo', 'liuge'],
        ['captain', 'gibbon'],
      ][round - 2]
      await submit(a, ids[0])
      await submit(b, ids[1])
    }
    for (const p of pages) {
      await p.click('#equipmentMenu[open] #saveEquipment')
      await p.click('#lockEquipment')
    }
    await Promise.all(pages.map((p) => p.waitForSelector('#showdown')))
    assert.equal(new Set(await a.locator('.lineup-character').allTextContents()).size, 2)
    await Promise.all(pages.map((p) => p.waitForSelector('#lobby', { state: 'hidden' })))
    assert.match(await a.innerText('#seriesMode'), new RegExp('BO' + bestOf))
    const server = await a
      .locator('.lineup')
      .evaluateAll((rows) => rows.findIndex((row) => !row.querySelector('.lineup-serve').hidden))
    assert.ok(server === 0 || server === 1)
    if (!round) firstServer = server
    assert.equal(server, firstServer ^ round % 2)
    const serving = pages[sweep ? 0 : server]
    await serving.keyboard.press('Space')
    await Promise.all(pages.map((p) => p.waitForSelector('#matchResult[open]')))
    assert.equal(await a.locator('#seriesResults span').count(), round + 1)
    if (round + 1 < games) {
      assert.ok((await a.isHidden('#ratingResult')) && (await b.isHidden('#nextRival')))
      await a.click('#rematch')
      await b.click('#rematch')
    }
  }
  const winner = pages[sweep ? 1 : 1 - firstServer]
  const loser = pages[sweep ? 0 : firstServer]
  const margin = sweep ? games : 1
  const gain = 16 + margin
  assert.equal(await winner.innerText('#ratingChange'), '积分  1500 → ' + (1500 + gain) + '  (+' + gain + ')')
  assert.equal(await loser.innerText('#ratingChange'), '积分  1500 → ' + (1500 - gain) + '  (-' + gain + ')')
  assert.equal(await winner.innerText('#ratingMargin'), '基础 +16 分 · 净胜 ' + margin + ' 局 +' + margin + ' 分')
  assert.equal(await loser.innerText('#ratingMargin'), '基础 -16 分 · 净负 ' + margin + ' 局 -' + margin + ' 分')
  await shot(b, sweep ? 'mobile-sweep' : 'mobile-final')
  await shot(a, sweep ? 'sweep' : 'final')
  await winner.click('#nextRival')
  await winner.waitForSelector('#queueTime')
  assert.match(await winner.innerText('#roomStatus'), new RegExp('BO' + bestOf))
  assert.deepEqual(errors, [])
  console.log(
    'Ranked BO' +
      bestOf +
      ' passed: blind bans, live previews, swapped picks, mobile, game breaks, Elo and requeue.',
  )
} catch (error) {
  for (const [i, p] of pages.entries()) {
    console.log((await p.locator('dialog[open]').allInnerTexts()).join(' ').slice(0, 420))
    await shot(p, 'failure-' + i)
  }
  console.log(errors)
  throw error
} finally {
  await browser?.close()
  if (service.exitCode === null) {
    const done = once(service, 'exit')
    service.kill()
    await done
  }
  await rm(folder, { recursive: true, force: true })
}
