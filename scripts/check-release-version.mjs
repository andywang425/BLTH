/**
 * @file 发布前版本号校验
 */

import { execFileSync } from 'node:child_process'
import { extractChangelog } from './extract-changelog.mjs'

// 所有文件均从指定提交读取，避免工作区或暂存区的改动干扰校验。
function readAt(ref, path) {
  return execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8' })
}

/**
 * 读取指定提交中 package.json 的版本号
 *
 * @param {string} ref git ref
 * @returns {string} 版本号
 */
function versionAt(ref) {
  return JSON.parse(readAt(ref, 'package.json')).version
}

/**
 * 校验并拆分版本号
 *
 * @param {string} version 版本号
 * @returns {[BigInt,BigInt,BigInt]} 拆分后的版本号数组
 */
function parts(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Invalid release version: ${version}`)
  }
  return version.split('.').map(BigInt)
}

// 本地默认校验源提交。CI 显式传入第三个参数，校验 GitHub 的临时合并结果。
const [baseSha, headSha = 'HEAD', targetSha = headSha] = process.argv.slice(2)
if (!baseSha) throw new Error('Usage: check-release-version.mjs <base> [head] [target]')
const base = versionAt(baseSha)
const baseParts = parts(base)
const [major, minor, patch] = baseParts
// 计算预期的版本号
let expected = patch + 1n >= 10n ? `${major}.${minor + 1n}.0` : `${major}.${minor}.${patch + 1n}`

// 只在 PR 源分支新增的提交中查找显式指定版本的 trailer。
const history = execFileSync(
  'git',
  [
    'log',
    '--format=%H%x00%(trailers:key=Release-Version-Override,only)%x00', // %x00 是空字符 \0
    `${baseSha}..${headSha}`, // head 可达而 base 不可达的提交，即本次 PR 新增的提交历史
  ],
  { encoding: 'utf8' },
).split('\0')

let overrideCommit
for (let i = 0; i + 1 < history.length; i += 2) {
  const trailers = history[i + 1].trim()
  if (!trailers) continue

  const commit = history[i].trim()
  if (overrideCommit || trailers.includes('\n')) {
    // 整个 PR 最多只能有一个 Override
    throw new Error('Expected only one Release-Version-Override trailer in this PR')
  }
  overrideCommit = commit

  const version = trailers.slice(trailers.indexOf(':') + 1).trim()
  const target = parts(version)
  const index = target.findIndex((part, i) => part !== baseParts[i])
  if (index === -1 || target[index] < baseParts[index]) {
    // 目标版本必须严格大于基准版本
    throw new Error(`Release-Version-Override ${version} must be greater than ${base}`)
  }

  if (versionAt(commit) !== version || versionAt(`${commit}^1`) === version) {
    // Override 必须写在真正修改版本号的提交上
    throw new Error(
      `Release-Version-Override must be on the commit setting package.json to ${version}`,
    )
  }
  expected = version
}

// 核对 3 个版本字段
const lock = JSON.parse(readAt(targetSha, 'package-lock.json'))
for (const [field, actual] of [
  ['package.json version', versionAt(targetSha)],
  ['package-lock.json version', lock.version],
  ['package-lock.json root package version', lock.packages?.['']?.version],
]) {
  if (actual !== expected) throw new Error(`${field}: expected ${expected}, got ${actual}`)
}
// 检查更新日志中是否存在一个目标版本的章节
extractChangelog(expected, readAt(targetSha, 'CHANGELOG.md'))
console.log(`Release version ${base} -> ${expected}`)
