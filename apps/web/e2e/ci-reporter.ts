import { appendFileSync } from 'node:fs'
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter'

// On each CI job's page: the slowest tests, and any that only passed on a retry. Warns on the run when a job's
// tests take longer than E2E_BUDGET seconds. Budgets are in ci.yml, about a third above the slowest normal run.

export default class CiReporter implements Reporter {
  private tests: { name: string; ms: number; retried: boolean }[] = []
  onTestEnd(test: TestCase, result: TestResult) {
    const name = `${test.parent.project()?.name} › ${test.location.file.split('/').pop()}:${test.location.line} › ${test.title}`.replaceAll('|', '\\|')
    if (result.status === 'passed') this.tests.push({ name, ms: result.duration, retried: result.retry > 0 })
  }
  onEnd(run: FullResult) {
    const retried = this.tests.filter((t) => t.retried), slowest = this.tests.toSorted((a, b) => b.ms - a.ms).slice(0, 10)
    // Playwright starts the clock before the test servers, which take about 20 s.
    const budget = Number(process.env.E2E_BUDGET ?? Infinity), seconds = Math.round(run.duration / 1000)
    for (const t of retried) console.log(`::warning title=Passed only on a retry::${t.name}`)
    if (seconds > budget) console.log(`::warning title=Tests are slower::${seconds} s, over the ${budget} s budget. The slowest are on the job's summary; docs/testing.md says what to do.`)
    const rows = (list: typeof slowest) => list.map((t) => `| ${(t.ms / 1000).toFixed(1)} s | ${t.name} |`).join('\n')
    const summary = `### ${this.tests.length} passed in ${seconds} s\n\n${retried.length ? `**Passed only on a retry**\n\n| Time | Test |\n| --- | --- |\n${rows(retried)}\n\n` : ''}**Slowest**\n\n| Time | Test |\n| --- | --- |\n${rows(slowest)}\n`
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
  }
}
