import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 从更新日志中提取指定版本的完整章节
 *
 * @param {string} version 版本号
 * @param {string} markdown 更新日志内容
 * @returns {string} 提取的章节内容
 */
export function extractChangelog(version, markdown) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Invalid release version: ${version}`)
  }

  // 统一换行符为 LF 并按二级标题切分
  const sections = markdown.replaceAll('\r\n', '\n').split(/(?=^## )/m)
  const prefix = `## [${version}]`
  // 找到唯一的目标版本章节
  const matches = sections.filter((section) => section.startsWith(prefix))
  if (matches.length !== 1) {
    throw new Error(`Expected one changelog heading for ${version}, found ${matches.length}`)
  }

  const section = matches[0].trimEnd()
  // 分离标题与正文
  const [heading, ...body] = section.split('\n')
  if (!/^ - \d{4}-(?:[1-9]|1[0-2])-(?:[1-9]|[12]\d|3[01])$/.test(heading.slice(prefix.length))) {
    // 版本号后必须为 " - YYYY-M-D"，月份和日期不得补零
    throw new Error(`Invalid release heading: ${heading}`)
  }
  // 只有分类标题的章节也视为空。
  if (!body.some((line) => line.trim() && !/^#{3,6}(?:\s|$)/.test(line.trim()))) {
    throw new Error(`Empty changelog for ${version}`)
  }
  return section
}

if (import.meta.main) {
  const [, , version, output] = process.argv
  const body = extractChangelog(version, readFileSync('CHANGELOG.md', 'utf8'))
  if (output) writeFileSync(output, body)
  else process.stdout.write(body)
}
