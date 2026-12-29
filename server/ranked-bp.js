import { athletes, playableId } from '../src/characters.js'
import { Series } from '../src/series.js'

const pool = Object.keys(athletes).filter((id) => playableId(id) === id)
const orient = (values, seat) => [values[seat], values[1 - seat]]

// Only the host advances this series. Room IDs change at every new draft,
// so delayed clicks from a previous game cannot spend the next ban or pick.
export class RankedBP {
  constructor(bestOf) {
    this.series = new Series(bestOf)
    this.used = [[], []]
    this.started = false
  }
  begin() {
    this.bans = [null, null]
    this.picks = [null, null]
    this.previews = [null, null]
    this.stage = 'ban'
    this.seconds = 20
  }
  available(seat) {
    // A retired pick can still be banned against the other seat. A pending
    // ban must not affect the opponent's options before both bans are in.
    if (this.stage === 'ban') return pool.filter((id) => !this.used.every((list) => list.includes(id)))
    return pool.filter(
      (id) => !this.used[seat].includes(id) && !this.bans.includes(id) && id !== this.previews[1 - seat],
    )
  }
  waiting(seat) {
    if (this.stage === 'ban') return !this.bans[seat]
    return this.stage === 'pick' && !this.picks[seat]
  }
  preview(seat, id) {
    if (this.stage !== 'pick' || this.picks[seat] || this.previews[seat] === id) return false
    if (id !== null && !this.available(seat).includes(id)) return false
    // Reserve the replacement and release the previous player atomically.
    this.previews[seat] = id
    return true
  }
  choose(seat, stage, id) {
    if (this.stage !== stage || !this.waiting(seat) || !this.available(seat).includes(id)) return false
    if (stage === 'ban') {
      this.bans[seat] = id
      if (this.bans.every(Boolean)) {
        this.stage = 'pick'
        this.seconds = 20
      }
    } else {
      if (this.previews[seat] !== id) return false
      this.picks[seat] = id
      if (this.picks.every(Boolean)) {
        this.stage = 'equipment'
        this.seconds = 45
      }
    }
    return true
  }
  record(score) {
    if (!this.series.record(score)) return false
    this.picks.forEach((id, i) => this.used[i].push(id))
    return true
  }
  summary(seat) {
    const { bestOf, target, wins, scores, finished } = this.series
    return { bestOf, target, wins: orient(wins, seat), scores: scores.map((s) => orient(s, seat)), finished }
  }
  draft(seat) {
    return {
      ...this.summary(seat),
      used: this.used[seat].slice(),
      rivalUsed: this.used[1 - seat].slice(),
      bans: [this.bans[seat], this.stage === 'ban' ? null : this.bans[1 - seat]],
      picks: orient(this.picks, seat),
      previews: orient(this.previews, seat),
      stage: this.stage,
      mine: this.waiting(seat),
      seconds: this.seconds,
    }
  }
}
