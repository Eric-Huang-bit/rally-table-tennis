import { athletes, playableId } from './characters.js'

const $ = (id) => document.getElementById(id)
const roster = Object.values(athletes).filter((p) => playableId(p.id) === p.id)

export function setupRankedDraft(send) {
  let selected, draft, pending
  const confirm = $('bpConfirm')
  const cards = roster.map((p) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.bpId = p.id
    button.style.setProperty('--player', p.color)
    const portrait = document.createElement('img')
    portrait.alt = ''
    portrait.src = 'assets/' + p.id + '.webp'
    const name = document.createElement('b')
    name.textContent = p.name
    const badge = document.createElement('span')
    button.append(portrait, name, badge)
    button.onclick = () => {
      if (pending || !draft?.mine) return
      if (draft.stage === 'pick') {
        send('preview', draft.previews[0] === p.id ? null : p.id)
        return
      }
      selected = p
      paint()
    }
    $('bpGrid').append(button)
    return { button, badge, p }
  })
  const clock = document.createElement('div')
  clock.className = 'bp-clock'
  clock.innerHTML = '<b></b><small>秒后自动选择</small>'
  $('bpGrid').append(clock)
  function paint() {
    const { bans, picks, previews, used, rivalUsed, stage, mine } = draft
    const banning = stage === 'ban'
    $('bpDraft').dataset.stage = stage
    for (const { button, badge, p } of cards) {
      const mark = bans.includes(p.id)
        ? bans[0] === bans[1]
          ? '双方禁用'
          : bans[0] === p.id
            ? '我方禁用'
            : '对手禁用'
        : picks[0] === p.id
          ? '我方锁定'
          : picks[1] === p.id
            ? '对手锁定'
            : previews[0] === p.id
              ? '我方预选'
              : previews[1] === p.id
                ? '对手预选'
                : used.includes(p.id) && rivalUsed.includes(p.id)
                  ? '双方已用'
                  : used.includes(p.id) && !banning
                    ? '我方已用'
                    : ''
      badge.textContent = mark
      button.dataset.state = mark
      button.disabled = (!!mark && previews[0] !== p.id) || !mine || pending
      button.setAttribute('aria-pressed', String(p === selected))
      button.title = p.name + ' · ' + (mark || p.style)
    }
    const action = banning ? '禁用' : '选择'
    const opponent = previews[1]
      ? '对手' + (picks[1] ? '锁定' : '预选') + ' · ' + athletes[previews[1]].name
      : '对手选人中'
    $('bpRival').textContent = banning ? draft.rivalName : opponent
    clock.lastChild.textContent = banning ? '秒后揭晓' : '秒后自动锁定'
    $('bpTurn').textContent =
      (mine ? '请' : '等待对手') + action + '角色' + (selected && mine ? ' · ' + selected.name : '')
    $('bpInfo').textContent =
      (mine && selected?.style) ||
      (banning
        ? '双方提交后同时公开禁用结果。'
        : mine
          ? '点击预选，再点取消。可换用对手之前的角色。'
          : '已锁定，等待对手确认。')
    confirm.textContent = pending ? '提交中…' : mine ? (banning ? '确认禁用' : '锁定角色') : '已锁定 ✓'
    confirm.disabled = !mine || !selected || pending
  }
  confirm.onclick = () => {
    if (confirm.disabled) return
    pending = true
    paint()
    send(draft.stage, selected.id)
  }
  return {
    update(bp) {
      draft = { ...bp, rivalName: draft.rivalName }
      selected = athletes[bp.previews[0]]
      pending = false
      paint()
    },
    open(pair) {
      draft = { ...pair.bp, rivalName: pair.rival.name }
      selected = null
      pending = false
      $('bpMe').textContent = pair.me.name + ' · 我方'
      $('bpScore').textContent = draft.wins.join(' ∶ ')
      paint()
      if (draft.mine) cards.find((c) => !c.button.disabled)?.button.focus({ preventScroll: true })
      const until = performance.now() + draft.seconds * 1000
      const tick = () => {
        const left = Math.max(0, Math.ceil((until - performance.now()) / 1000))
        clock.firstChild.textContent = left
        clock.classList.toggle('urgent', left <= 5)
      }
      tick()
      return setInterval(tick, 250)
    },
    retry() {
      pending = false
      paint()
    },
  }
}
