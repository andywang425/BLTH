/**
 * @file GitHub Release 综合检查
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'

// 必须发布的 3 个文件
const files = [
  'dist/bilibili-live-tasks-helper.user.js',
  'dist/bilibili-live-tasks-helper.min.user.js',
  'dist/bilibili-live-tasks-helper.meta.js',
]

/**
 * 检查本地产物文件是否存在且非空，计算 SHA-256 摘要
 *
 * @returns 本地附件描述数组，字段含义如下：
 * - path: 本地路径，用于后续上传
 * - name: 文件名，用于匹配远端附件
 * - size: 文件大小（字节）
 * - digest: SHA-256 摘要
 */
export function checkFiles() {
  return files.map((path) => {
    const stat = statSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile() || !stat.size) throw new Error(`Missing or empty release file: ${path}`)
    const digest = 'sha256:' + createHash('sha256').update(readFileSync(path)).digest('hex')
    return { path, name: basename(path), size: stat.size, digest }
  })
}

// GitHub 在上传中断后可能保留一个占用原文件名的空附件。
function isEmptyStarter(asset) {
  return asset.state === 'starter' && asset.size === 0 && asset.digest == null
}

/**
 * 判断 Release 状态。starters 仅记录补传前需复核的空附件。
 *
 * @param param0 各参数含义如下：
 * - tag: 期望的标签名
 * - sha: 本次发布对应的合并提交 SHA
 * - tagSha: 远端标签实际指向的提交 SHA；没有标签则为空
 * - release: GitHub Release 对象；不存在则为 null
 * - body: 从更新日志提取出的预期 Release 说明
 * - assets: `checkFiles()` 返回的本地附件描述数组
 *
 * @returns {{state:'create'|'draft'|'repair'|'complete', missing:string[], starters:{id:number,name:string}[]}}
 * - create: Release 不存在。后续动作：如果标签也不存在，先创建标签，然后创建 Release 并上传附件
 * - repair: 正式 Release 存在，但缺少附件。后续动作：上传 missing 中的文件
 * - draft: Release 是草稿，其他内容一致。后续动作：补传缺失附件，并将草稿转为正式发布
 * - complete: 正式 Release 完整且完全一致。后续动作：无，不再执行创建或修复
 */
export function checkRelease({ tag, sha, tagSha, release, body, assets }) {
  // 如果远端标签存在，必须指向本次 PR 的合并提交
  if (tagSha && tagSha !== sha) throw new Error(`${tag}: expected ${sha}, found ${tagSha}`)
  // Release 不存在，返回 create
  if (!release) return { state: 'create', missing: files, starters: [] }
  // Release 已存在，收集所有不一致项
  const differences = []
  // 检查标签是否缺失
  if (!tagSha) differences.push(`Missing tag ${tag} at ${sha}`)
  // 检查预发布标记和 Release 名称
  if (release.prerelease || release.name !== tag)
    differences.push(
      `Unexpected release name or prerelease flag: ${release.name}, ${release.prerelease}`,
    )
  // 检查 Release 说明
  const actualBody = (release.body ?? '').replaceAll('\r\n', '\n')
  if (actualBody !== body)
    differences.push(`Release body differs:\nexpected:\n${body}\nfound:\n${actualBody}`)
  // 检查远端附件
  const missing = []
  const starters = []
  for (const asset of assets) {
    const remote = release.assets.find((item) => item.name === asset.name)
    // 记录附件缺失，后续可以补传
    if (!remote) {
      missing.push(asset.path)
    } else if (isEmptyStarter(remote) && Number.isSafeInteger(remote.id) && remote.id > 0) {
      starters.push({ id: remote.id, name: remote.name })
      missing.push(asset.path)
    } else if (
      remote.state !== 'uploaded' ||
      remote.size !== asset.size ||
      remote.digest !== asset.digest
    ) {
      // 附件存在但状态或内容不正确，报错
      differences.push(
        `${asset.path}: expected uploaded ${asset.size} bytes ${asset.digest}, found ${remote.state} ${remote.size} bytes ${remote.digest}`,
      )
    }
  }
  // 拒绝计划外的远端附件
  for (const remote of release.assets) {
    if (!assets.some((asset) => asset.name === remote.name))
      differences.push(`Unexpected asset: ${remote.name}`)
  }
  if (differences.length) throw new Error(differences.join('\n'))
  const state = release.draft ? 'draft' : missing.length ? 'repair' : 'complete'
  return { state, missing, starters }
}

// 只在恢复步骤执行写操作。按 ID 再查一次，避免按文件名删除已重新上传的附件。
function resumeRelease(tag, { state, missing, starters }) {
  if (state !== 'draft' && state !== 'repair') throw new Error(`Cannot resume ${tag}: ${state}`)
  for (const file of missing) {
    const starter = starters.find(({ name }) => name === basename(file))
    if (starter) {
      const path = `repos/{owner}/{repo}/releases/assets/${starter.id}`
      const current = JSON.parse(execFileSync('gh', ['api', path]))
      if (current.id !== starter.id || current.name !== starter.name || !isEmptyStarter(current)) {
        throw new Error(`Asset ${starter.id} changed, refusing to delete ${starter.name}`)
      }
      console.log(`Removing empty starter ${starter.name} (ID ${starter.id})`)
      execFileSync('gh', ['api', '--method', 'DELETE', path], { stdio: 'inherit' })
    }
    execFileSync('gh', ['release', 'upload', tag, file], { stdio: 'inherit' })
  }
  if (state === 'draft') {
    execFileSync('gh', ['release', 'edit', tag, '--draft=false'], { stdio: 'inherit' })
  }
}

if (import.meta.main) {
  const assets = checkFiles()
  // files 只检查本地文件；inspect 和 verify 只读远端；resume 恢复中断的上传。
  const [, , mode, sha, bodyPath] = process.argv

  if (mode !== 'files') {
    if (!['inspect', 'resume', 'verify'].includes(mode)) {
      throw new Error('Expected files, inspect, resume or verify')
    }
    const body = readFileSync(bodyPath, 'utf8')
    // 根据包版本生成标签名
    const tag = 'v' + JSON.parse(readFileSync('package.json')).version
    const ref = `refs/tags/${tag}`
    // 兼容附注标签，^{} 解引用后指向实际提交
    const refs = execFileSync('git', ['ls-remote', 'origin', ref, ref + '^{}'], {
      encoding: 'utf8',
    })
    const tags = new Map(
      refs
        .trim()
        .split('\n')
        .map((line) => line.trim().split(/\s+/).reverse()),
    )
    // 优先取解引用后的提交
    // 这样无论使用哪种 Git 标签，都能拿到最终所指向的提交的 SHA
    const tagSha = tags.get(ref + '^{}') ?? tags.get(ref)
    // 同时查询上传中断后留下的草稿。API 失败时直接终止。
    const records = execFileSync(
      'gh',
      [
        'api',
        '--paginate', // 遍历所有分页，避免旧 Release 较多时漏查
        'repos/{owner}/{repo}/releases?per_page=100',
        '--jq',
        `.[] | select(.tag_name == ${JSON.stringify(tag)}) | @json`, // 只保留目标标签对应的 Release，将结果输出为完整 JSON
      ],
      { encoding: 'utf8' },
    ).trim()
    const release = records ? JSON.parse(records) : null
    const result = checkRelease({ tag, sha, tagSha, release, body, assets })
    const { state } = result
    console.log(JSON.stringify({ tag, sha, tagSha, ...result, assets }, null, 2))
    if (mode === 'resume' && state !== 'complete') resumeRelease(tag, result)
    // verify 模式只接受 complete，否则就报错让工作流失败
    if (mode === 'verify' && state !== 'complete') throw new Error(`${tag} is ${state}`)
    if (mode === 'inspect' && process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `tag=${tag}\nstate=${state}\ncreate_tag=${!tagSha}\n`,
      )
    }
  }
}
