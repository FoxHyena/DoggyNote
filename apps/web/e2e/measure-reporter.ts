// Temporary: per-test timings and where the time goes. Not for main.
import { writeFileSync } from 'node:fs'
import type { Reporter, TestCase, TestResult, TestStep } from '@playwright/test/reporter'

export default class Measure implements Reporter {
  rows: unknown[] = []
  begin = 0
  onBegin() { this.begin = Date.now() }
  onTestEnd(test: TestCase, r: TestResult) {
    const by: Record<string, number> = {}
    const add = (s: TestStep) => {
      if (s.category === 'pw:api' || s.category === 'expect') {
        const k = s.category === 'expect' ? 'expect' : s.title.replace(/[("'].*/, '').trim().split(' ').slice(0, 3).join(' ')
        by[k] = (by[k] ?? 0) + s.duration
        if (s.category === 'expect') return
      }
      if (s.category === 'hook' || s.category === 'fixture') by[`${s.category}:${s.title}`] = (by[`${s.category}:${s.title}`] ?? 0) + s.duration
      s.steps.forEach(add)
    }
    r.steps.forEach(add)
    this.rows.push({ p: test.parent.project()!.name, f: test.location.file.split('/').pop(), l: test.location.line, t: test.titlePath().slice(3).join(' › '), s: r.status, retry: r.retry, w: r.workerIndex, at: r.startTime.getTime() - this.begin, d: r.duration, by, e: r.errors.map((e) => (e.message ?? '').replace(/\x1b\[[0-9;]*m/g, '').slice(0, 1500)) })
  }
  onEnd(r: { duration: number }) { writeFileSync('measure.json', JSON.stringify({ duration: r.duration, begin: this.begin, rows: this.rows })) }
}
