/**
 * @file 合并前和发布时均读取 PR 的最新正文，避免重跑时使用旧事件中的正文
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { extractChangelog } from './extract-changelog.mjs'

const [, , prNumber, output] = process.argv
if (!/^\d+$/.test(prNumber)) throw new Error('Expected a PR number')

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const expected = extractChangelog(version, readFileSync('CHANGELOG.md', 'utf8'))
const { body } = JSON.parse(execFileSync('gh', ['pr', 'view', prNumber, '--json', 'body']))
if (body?.replaceAll('\r\n', '\n') !== expected) {
  throw new Error(`PR #${prNumber} body differs from CHANGELOG.md for ${version}`)
}
if (output) writeFileSync(output, expected)
