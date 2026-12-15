---
name: blth-release
description: Automates the BLTH release flow. Invoke when the user wants to prepare a release, publish a new version, merge the release PR, or sync master back to dev.
---

# BLTH Release

执行 BLTH 项目的发版流程。

## 目标

按项目约定完成以下事项：

1. 按默认进位或用户指定的版本确定目标版本号
2. 结合提交历史检查 `CHANGELOG.md` 是否漏项，确认 `Unreleased` 有实际内容
3. 更新 `package.json` 和 `package-lock.json`，将 `Unreleased` 的内容整理成新版本条目
4. 提交并推送改动
5. 创建并合并目标为 `master` 的 PR
6. 等待 GitHub Actions `Release` 工作流完成
7. 将 `master` 的发布提交同步回 `dev`

## 仓库约定

- 日常开发使用 `dev`，发布分支和 GitHub 默认分支为 `master`
- 目标为 `master` 的 PR 关闭时会触发 `.github/workflows/build.yaml` 中的 `Release` 工作流。仅当 PR 已合并且来自本仓库的 `dev` 分支时，才执行 `release` 任务
- `CHANGELOG.md` 的版本标题格式必须保持为：

```md
## [7.2.9] - 2026-5-24
```

注意：

- 月和日不要补零
- 不要改动旧版本内容的顺序和层级
- 仅把 `Unreleased` 下已有内容转移为新版本标题，不要凭空编造功能点

## 版本号规则

只处理三段式版本号 `major.minor.patch`。

用户明确指定新版本（如 `8.0.0`）时采用该值。三个分量须为无前导零的非负整数，按 major、minor、patch 依次进行数值比较，目标版本必须高于 `origin/master` 的项目版本。

未指定版本时使用默认规则：

1. 默认将最后一位 `patch + 1`
2. 如果最后一位加一后 >= `10`，则：
   - `patch = 0`
   - `minor = minor + 1`
3. `major` 保持不变

示例：

- `7.2.9` -> `7.3.0`
- `7.2.8` -> `7.2.9`

## 执行步骤

### 1. 收集上下文

先确认以下内容：

- 当前分支是否为 `dev`
- 工作区是否干净；若存在与发版无关的未提交改动，先暂停并询问用户
- 本地 `dev` 是否与远端同步
- 本地是否已安装并登录 `gh`
- 用户是否主动提及要关闭 issue；如果没有，默认不要关闭任何 issue
- 如用户希望 agent 帮忙判断，可在合并 PR 前检索当前 open issues，整理出可能相关的候选项，再交由用户确认

以下命令彼此独立，应在一次工具调用中并行执行：

```bash
git branch --show-current
git status --short
gh auth status
```

先 fetch，再识别本次发布的进度：

```bash
git fetch origin --tags
git rev-list --left-right --count dev...origin/dev
git log --oneline origin/dev..dev
git log --oneline origin/master..dev
gh pr list --base master --head dev --state all --json number,url,title,state,headRefOid,headRepositoryOwner,isCrossRepository,mergeCommit
gh release list --limit 10 --json tagName,isDraft
```

只匹配本仓库 dev 到 master 的 PR。以本次请求的版本（续跑时）、package 版本、changelog 条目和准备提交识别同一次发布。必要时按版本检索历史 PR，并用 `gh release view v<version>` 查询确切记录。

1. 本地与远端分叉时展示双向提交并停止。仅落后时快进到 `origin/dev`，仅领先时逐个核对提交。已准备且尚未推送的版本提交进入步骤 5。若本地恰好指向尚未回同步的发布合并提交，进入步骤 9 核验发布。其他本地独有提交交维护者决定。
2. 已有匹配的合并 PR 时记录其源 SHA、merge commit SHA，进入步骤 9。若发布已核验且 `git merge-base --is-ancestor <mergeCommit> origin/dev` 成功，报告该版本已完成。开始新的发布时，上一版已完成且有新的待发布改动才进入准备流程。
3. 续跑时先核对本次指定的版本与已准备的版本或打开的发布 PR；不一致时报告双方版本，等待维护者决定。已有打开的发布 PR 时复用其编号和版本，从步骤 7 核对正文、审阅和等待检查。已有准备提交（包括旧格式的准备提交）时核对 package、锁文件、changelog 与准备提交中的版本选择（默认进位或显式 trailer），再从步骤 5 继续。仅缺 PR 时创建一次。
4. 若工作区中已有未提交的升版改动，先比对 HEAD、锁文件和更新日志，确认属于本次准备后用已有目标版本补齐剩余步骤。发现矛盾（例如同一版本另一份发布记录、已关闭未合并的 PR）时暂停并列出详情。
5. 只有确认正在开始新版本且没有本次准备记录时才执行步骤 2。续跑时若尚未生成新版本条目，也须先按步骤 3 确认日志内容。

### 2. 计算新版本号

读取 `git show origin/master:package.json` 中的版本，按“版本号规则”确定目标版本。此时只计算版本号，等步骤 3 确认日志后再修改版本文件。

### 3. 用 commit 历史补查漏写项

在动手改 `CHANGELOG.md` 之前，先对照最近的 commit 记录，确认 `## [Unreleased]` 段落是否漏写了重要变更。重点关注：

- 用户可见的新功能
- bug 修复
- 行为变更
- 删除或弃用
- 值得记录的开发向改动

定位上一版本与比对范围：

1. 用 `gh release list --exclude-drafts --exclude-pre-releases --limit 1 --json tagName` 获取最近一次正式发布的 tag。若取不到，从 `origin/master:CHANGELOG.md` 解析最近一个已发布版本号并加上 `v` 前缀。
2. 用 `git fetch origin --tags` 更新本地 tag。若无法确认上个正式版本或对应 tag 不存在，暂停并报告原因。
3. 用 `git log --oneline <previousTag>..HEAD` 查找上次发布后值得写入更新日志的变更。这个范围也可能包含上次打 tag 后已经合入 `master` 的提交。归纳本次发布 PR 引入的改动时，以步骤 8 的文件差异为准。

处理原则：

- 此步骤默认只做比对和整理候选项，不要直接修改 `CHANGELOG.md`
- 如果判断 `Unreleased` 存在漏项，必须先把候选项列给用户，明确征得同意后再补写
- 补写位置是 `## [Unreleased]` 段落本身，不要凭空新建版本块（移动到新版本块是下一步的事）
- 若用户明确不补写且已有有效条目，保留原文继续。若 `Unreleased` 为空或只有分类标题，须先取得用户同意并补入实际条目，或采用用户提供的正文。若仍为空，暂停发版，说明空章节无法通过校验
- 只把值得进入 changelog 的内容补进去；不要逐条照抄 commit message
- 保持现有分类风格，如 `新增`、`修复`、`调整`、`删除`

### 4. 更新版本文件和 CHANGELOG

确认 `Unreleased` 有实际条目后，执行以下命令同步更新 `package.json` 和 `package-lock.json`。续跑时若已生成目标版本章节，直接核对该章节的正文，允许顶部 `Unreleased` 为空。三个版本字段已是目标值时跳过此命令。

```bash
npm version <newVersion> --no-git-tag-version
```

`--no-git-tag-version` 阻止 npm 自动提交和打 tag。随后按以下规则整理 `CHANGELOG.md`，已有对应版本条目时只核对，不重复创建。

1. 保留顶部的 `## [Unreleased]` 标题，供后续开发继续累计未发布变更
2. 将 `Unreleased` 下方现有内容（含步骤 3 已补写进去的条目）原样移动到一个新的版本条目，紧跟在 `## [Unreleased]` 下方
3. 新版本标题格式为：

   ```md
   ## [<newVersion>] - <YYYY-M-D>
   ```

   处理后的顶部结构示例：

   ```md
   ## [Unreleased]

   ## [7.3.0] - 2026-5-24

   ### 新增

   - 某个新功能
   ```

4. 日期使用当前本地日期，月份和日期不要补零
5. 保留文件其他历史条目不变

### 5. 本地校验

在仓库根目录核对当前 Node 版本与 `.nvmrc` 完全一致。版本不符时先切换，再按锁文件安装依赖，依次运行与 CI 相同的代码检查、格式检查、Markdown 检查和构建。

```bash
node -e "if (process.versions.node !== require('node:fs').readFileSync('.nvmrc', 'utf8').trim()) process.exit(1)"
npm ci
npm run lint:check
npm run format:check
npm run docs:check
npm run build
```

即使只改了文档和版本号，也执行完整校验。本次准备引入的问题修复后重新校验。若为仓库已有问题，暂停并报告失败命令和原因，待维护者决定修复方案。校验通过后才继续。

### 6. 提交并推送

提交内容仅包含本次发版准备涉及的文件。

推荐提交信息：

```text
chore: 准备发布 <newVersion>
```

用 `git add package.json package-lock.json CHANGELOG.md` 暂存准备文件，按版本来源选择提交命令。

- 默认进位时执行 `git commit -m "chore: 准备发布 <newVersion>"`。
- 用户明确指定版本时执行 `git commit -m "chore: 准备发布 <newVersion>" --trailer "Release-Version-Override: <newVersion>"`，将唯一的 trailer 写入设置该版本的提交。

如有必要的构建修复或发版说明补充，也须在校验前提交。复用已有准备提交时跳过提交操作。确认工作区干净、本地待推送提交均属于本次发版，再依次校验和推送，校验失败时停止。

```bash
node scripts/check-release-version.mjs origin/master HEAD
git push origin dev
```

版本校验脚本的参数依次为基准提交、源提交（默认 `HEAD`）和待检查的提交（默认与源提交相同）。脚本从基准到源提交的新增历史读取 trailer，从待检查的提交读取两个版本文件和更新日志。CI 显式传入临时合并提交作为第三个参数。

### 7. 创建发布 PR

创建一个从 `dev` 到 `master` 的 PR。

要求：

- 标题：新版本号，例如 `7.3.0`
- Base：`master`
- Head：`dev`
- Body：`CHANGELOG.md` 中从新版本标题开始，到下一个版本标题之前的整段内容

在系统临时目录创建本次专用文件（PowerShell 可用 `New-TemporaryFile`），由 Node 直接写入 UTF-8 正文：

```bash
node scripts/extract-changelog.mjs <newVersion> <tempBodyFile>
gh pr create --base master --head dev --title "<newVersion>" --body-file <tempBodyFile>
```

已有 PR 时跳过创建。在与 PR 源提交一致的干净工作区执行 `node scripts/check-release-notes.mjs <prNumber>`。脚本读取最新 PR 正文，将 CRLF 转为 LF 后与提取结果逐字比较。若有差异，用 `gh pr view <prNumber> --json body` 读取正文并列出差异，交维护者决定。修改 PR 正文会重新触发 CI，合并前须再次核对。

创建后记录：

- PR 编号
- PR URL

### 8. 合并发布 PR

合并前再次确认：

- 用 `gh pr view <prNumber> --json baseRefOid,headRefOid,mergeStateStatus` 记录发布 PR 的目标和源提交 SHA。用 `git diff <baseRefOid>...<headRefOid>` 审阅两个分支的共同祖先到源提交的文件差异。若状态为 `BEHIND`，暂停并报告需要先将 `master` 的新提交同步到 `dev`。
- 用 `gh pr checks <prNumber> --required --json name,state,link` 查找 `Check code and build userscript`。尚未出现、排队或运行中时每 15 秒重查，最多等待 15 分钟。超时报告检查状态和链接，若检查始终未出现，核对触发条件和分支保护配置。只有最新检查为 `SUCCESS` 才继续。
- 检查失败时从链接的 `/actions/runs/<runID>/` 取得 run ID，用 `gh run view <runID> --log-failed` 展示失败日志，并按下方“异常处理”决定是否重试。
- 合并前再次核对两个 SHA 和正文。任一 SHA 变化时重新审阅，正文或提交变化后重新等待 CI。

关于 issue 关闭的处理规则：

- 如果用户没有提及 issue，默认不关闭任何 issue，也不要主动在 merge message 中填写关闭语句
- 如果用户明确表示希望 agent 帮忙找候选 issue，可以检索当前 open issues，并结合本次 changelog、PR 标题、PR 内容和最近相关提交，整理出"可能应关闭"的 issue 列表
- agent 只能提供候选项或列出 open issues 供用户选择，不能替用户决定关闭哪些 issue
- 只有在用户明确确认后，才能在 merge message 中填写 `close #123`、`fix #123` 等关闭语句

合并要求：

- title 使用默认值
- merge message 可以写：

```text
close #123
```

或：

```text
fix #123
```

如果需要关闭多个 issue，可以一行一个，或按 GitHub 支持的关键字写在同一消息中。

推荐命令示例：

```bash
gh pr merge <prNumber> --merge --match-head-commit <reviewedHeadSha> --body "close #123"
```

没有 issue ID 时省略 `--body`，保留 `--match-head-commit`。

### 9. 等待 Release 工作流

用 `gh pr view <prNumber> --json headRefOid,mergeCommit,mergedAt` 记录已合并 PR 的源提交、合并提交和合并时间。每 15 秒执行一次以下查询，最多等待 5 分钟。用源提交 SHA 查找对应的 run，确认创建时间与 PR 合并时间相符。

```bash
gh run list --workflow build.yaml --event pull_request --commit <headSha> --json databaseId,url,headSha,createdAt,status,conclusion
```

未找到时报告 PR、源 SHA 和查询时间，下次从此处继续。找到后记录 URL，执行 `gh run watch <runID> --exit-status` 等待结束。失败时读取 `gh run view <runID> --log-failed`，按下方“异常处理”决定是否重试。

发布任务检出合并提交，再次核对最新 PR 正文，检查远端 tag、Release 和三个构建产物。必须确认 `Verify release tag, notes and assets` 步骤成功，跳过的任务不算发布成功。续跑时还要核对远端 tag（附注标签取解引用后的 SHA）、PR 和 Release 正文，并用原 run 成功日志中的文件大小和 SHA-256 核对附件。核验通过后进入步骤 10。

### 10. 将 master 同步回 dev

本次发布的合并提交以审阅过的 `dev` 源提交为父提交之一。若 `dev` 没有分叉，就可以快进到该合并提交，不额外产生反向合并提交。

先执行 `git fetch origin`。若 `git merge-base --is-ancestor <mergeCommit> origin/dev` 成功，远端已包含本次发布，直接报告同步完成。否则检查 `git merge-base --is-ancestor origin/dev <mergeCommit>`。若已分叉，展示 `git log --left-right --oneline origin/dev...<mergeCommit>` 并暂停，不自行 rebase 或强推。

确认当前分支是 `dev`、工作区干净。仅落后时执行 `git merge --ff-only origin/dev`。用 `git rev-list --left-right --count dev...origin/dev` 确认两侧均为 0。若本地已快进到本次合并提交但尚未推送，核对 SHA 后可直接进入推送步骤。发现其他本地独有提交时暂停。

```bash
git merge --ff-only <mergeCommit>
git rev-parse dev
```

仅在快进成功且本地 `dev` 恰好指向本次合并提交时，推送该 SHA 并验证远端包含它。任何命令失败都应停止并报告原因。

```bash
git push origin <mergeCommit>:refs/heads/dev
git fetch origin
git merge-base --is-ancestor <mergeCommit> origin/dev
```

## 异常处理

每个 run 最多自动重试一次。重跑前用 `gh run view <runID> --json attempt,createdAt` 确认仍为首次运行且距创建未满 30 天。只有下列两种情况允许自动重试，重跑后重新等待结果并核验。

| 情况 | 操作 |
| --- | --- |
| CI 或 Release 因明确的临时网络错误、服务端 5xx 或上传中断失败 | 用 `gh run rerun <runID> --failed` 重跑失败任务 |
| 已成功的 Release 后来仅缺少附件 | 用 `gh run rerun <runID>` 重跑整个工作流 |

Release 的恢复步骤会补传缺失附件。对上传中断留下的同名占位附件，仅当按 ID 复查后名称不变、状态仍为 `starter`、大小为 0 且无摘要时才删除并补传。核验步骤只读，不删除或覆盖文件。重跑使用原提交，旧工作流不会自动获得后续修复。

若 tag 指向错误、正文或名称不符、附件复查时发生变化或已上传附件的大小、SHA-256 不符，展示期望值与实际值并暂停。其他失败、超出重试范围或需要额外修改远端内容时，报告日志和可选修复方案，等维护者确认。

## 与用户确认的关键点

执行过程中，以下情况需要先问用户：

- 工作区存在无关改动
- `Unreleased` 为空、仅有分类标题或存在需要补写的条目
- changelog 与 commit 记录存在不确定映射
- agent 检索到了可能相关的 issue 候选项，需要用户确认是否关闭
- 用户希望从当前 open issues 中选择需要关闭的 issue
- 合并 PR 时需要填写哪些 issue 关闭语句
- 超出上述自动重试范围的工作流修复

## 输出要求

完成后向用户汇报：

- 新版本号
- 已更新文件
- 发布 PR 和 Release 的链接
- GitHub Actions 结果
- 是否已关闭相关 issue
- 是否还有人工后续动作

如果流程中断，也要明确停在第几步、原因是什么、下一步建议是什么。
