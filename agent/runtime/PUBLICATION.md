# Orbit 单仓库公开提案

本轮提供“私人整理预览 → 确认准确版本 → PR → CI → 合并 → 部署与索引核对”。缺失发布身份配置时保持关闭。历史及测试 open_pr 任务只创建 PR，不能升级为自动合并；新 merge_and_deploy 必须在公开前明确授权。程序更新、模拟回归和真实 Owner 发布验收分别判断。

## 公开边界与检查顺序

1. 正常学习、候选与不可变私人提案沿用现有流程。支持已注册文章的精确末尾增补，或一篇独立新文章及受限登记增量；不删除或改写旧正文，不改变既有分类与知识身份。
2. 打开“公开 PR 审阅”，查看拟公开文件全文、PR 标题/描述、分支和提交信息。本人查看正文和归类，确认该版本可公开放入网站；页面明确说明创建公开分支/提交时正文即公开，测试失败也不能把它视为私人草稿。
3. `POST /api/proposals/:id/publication` 仅接收版本、私人提案摘要、公开投影摘要、内容选择确认与公开范围确认（旧客户端的技术/行文确认仍兼容）。服务端从验证的 Owner 身份创建绑定所选 scope 的批准和幂等任务（open_pr 为 15 分钟，merge_and_deploy 为一小时）；不接受客户端 Owner、路径、正文、来源清单或批准对象。
4. 公共 payload 通过允许字段重新构造：准确正文 after-image、公开文章标题、固定 PR 描述和结构校验 receipt。不复制私人 envelope、候选/会话/来源 IDs、私人来源、编辑备注或模型理由。正文自身是否适合公开仍须本人审阅，不能靠自动字段过滤判断。
5. GitHub App 只安装现有 Atlas 仓库。控制器只创建确定性 `orbit/content-*` 分支、一个准确内容提交和 PR，不直接更新 main ref、不强推、不修改工作流。仅 merge_and_deploy 在准确 CI 通过且批准仍有效时调用匹配 head 的 merge API，不绕过实际保护规则。每次写入前重验批准、候选/提案版本、main 与规范；旧批准不做自动 rebase。每 Owner 滚动 24 小时最多 10 个公开 PR 任务。
6. 现有 `check.yml` 自动运行。新增 `Validate Orbit knowledge change` 从可信 PR base checkout 执行，读取公开 Git objects，核对单提交、准确 base、规范摘要、允许的普通文件集合、完整 before/after 摘要和受限增量范围，再复用 `agent/change_validation.py` 的语义、内容、构建、渲染门禁。它不接收 D1 私人提案、不伪造公开证据、不证明技术事实正确。
7. Orbit 从 GitHub 核对准确 PR/head、固定工作流路径、run 与三个成功 job，再决定是否满足所选执行范围。main、分支、PR 或候选变化会阻塞后续执行。页面只轮询小状态接口；仅 PR 模式等待后续独立授权；自动发布模式沿用已确认准确版本的批准，分别核对真实合并、Pages 和索引。

公开确认包含所有拟公开的正文；私人来源引用不会自动变成公开引用。需要让读者查阅的资料应在实际正文中有合适的公开出处。公开 receipt 只有结构绑定字段，不承担证据核实或 Owner 身份证明。

当前个人学习模式不要求来源核验。Owner 选择内容并确认公开，参考链接可留空；这不等同于来源已验证。material_selection 只留在私人提案中，不进入公开投影。

公开文章只保留知识内容，遵循 `CONTENT_STYLE_GUIDE.md` 的正文边界。准备阶段在生成不可变预览前去掉明确的私人状态行、标题流程标签；混在技术段落中的流程说明被拒绝，不能整段删掉或额外自动调用模型。技术假设、验证范围、未知与研究局限保留，原始候选和私人审阅信息保持原样。共享规则由运行时准备/公开投影与仓库内容校验共同检查；确认后的公开文件不再清洗或静默改写，旧版本包含此类说明时须重新准备准确版本。

## 配置与权限

沿用 Cloudflare Free、既有 D1 表与现有公开仓库，不新建校验仓库、机器 gateway 或数据库 migration。PR #24 的独立执行器接入工具不属于此路线。

GitHub App 的 repository permissions：Metadata:read（隐含）、Contents:write、Pull requests:write、Actions:read；仅选择 `yuechuanhou/embodied-ai-atlas`，不授予 Workflows/Administration/Actions 写权限。GitHub Contents 权限本身覆盖仓库，路径与操作白名单由确定性服务及 main 保护规则共同限制，不能声称 App 提供了 content/ 目录级授权。该权限需要 Owner 一次性明确安装，不能复用仅供读取的 token 或向模型提供凭据。

一次性操作步骤、密钥格式转换和验收入口见 [PUBLICATION_SETUP.md](PUBLICATION_SETUP.md)。

Worker Secrets：

- `PUBLICATION_APP_PRIVATE_KEY`：本地转换后的 PKCS#8 PEM，仅存服务端。
- `PUBLICATION_CONFIG`：准确接入后设置下列 JSON。默认缺失或 `enabled:false` 时，私人审阅和导出继续可用，创建 PR 被阻止。

```json
{
  "enabled": true,
  "repository": "yuechuanhou/embodied-ai-atlas",
  "repository_id": "1464728578",
  "owner_id": "115120514",
  "app_id": "<实际 App ID>",
  "installation_id": "<实际 installation ID>"
}
```

installation token 被进一步限定为上述准确仓库 ID 和权限，短期缓存，不进前端、模型或 CI。这里只读核对 Actions，不 dispatch workflow；PR 事件自然触发现有 CI。程序更新仍是手动批准的 `Update private Atlas Worker`，不与日常知识 PR 混淆。

## 状态、并发和恢复

复用 `approvals` 和 `jobs`，公开投影摘要、配置摘要及 GitHub 阶段标识持久保存在私人任务中。相同版本/摘要的重复请求返回同一任务，不创建第二份批准或 PR。D1 乐观锁阻止并行推进，写入前保存 `pending_action`，外部成功后才记录里程碑。

网络结果不明时仅以固定错误码停止，不自动重发、删除分支、回滚或调用模型。重新打开页面通过准确分支、单提交、公开正文摘要和 PR 内容只读核对；已完成阶段恢复后，可由本人明确继续原批准任务。查询不到结果不等于写入未发生，不盲目重试。批准到期、撤销或依据变化后停止对应写入；遗留公开分支/任务须单独核对，不能静默清理或重复公开。PR 已创建则可继续读取 CI，即使创建批准已过期；读取不赋予合并权。

只有准确 merge revision 的成功部署及知识索引/正文摘要全部匹配后才显示已发布。外部手动合并只标为外部操作，不推断部署或索引成功。启用创建 PR 前，将 main Ruleset 加入来自 GitHub Actions 的 `Validate Orbit knowledge change` 必需检查；现有 `check` 和 `Validate private runtime from a clean checkout` 保留。仓库内配置模板已更新，不代表远端设置已应用。普通工程 PR 跳过该知识专属 job；知识分支上跳过该 job 不会被 Orbit 当作通过。真实接入验收至少覆盖一份实际允许公开的文章增补、CI 回显、刷新恢复和后续人工确认；自动化回归仅使用合成材料。

## 精简整理与执行范围

新私人提案默认 merge_and_deploy，但生成不是发布授权。预览同时展示实际增补、私人来源与可展开的完整 after-image/PR 信息；点击“确认公开并发布此版本”才记录批准。普通模式不需要再勾一个重复的公开复选框。测试模式可先选择 open_pr，仅创建 PR。

私有阶段切换范围只创建不可变新版本，不调用模型；已有公开任务拒绝升级。合并前再次检查批准、最新候选和提案、main、契约、准确 head 和三项真实成功 job，核对两父提交、准确文件集合及 after-image。网络结果不明只读核对，不重放合并。既有 cron 每次最多推进一个明确获批的自动任务；不新增数据库迁移或付费服务。

固定规范输入从已验证的规范原文提取，不另维护规则摘要；完整规范与提取器均绑定契约。相关全文去重后传入，相关检索排除已完整提供的目标文章。相同材料复用成功或待补充结果；明确重新整理才另计模型调用。已知供应商用量独立于输出校验结算，未知结果保留预算预留。

## 已有 PR 的发布授权续期

自动发布的授权过期后，打开原提案可重新审阅相同正文并授权一小时。新的不可变提案版本和批准沿用原任务及 PR，后台按新批准的到期时间调度。若 main 已有兼容的维护更新，先在原提案选择「同步原 PR 到最新 main」，再选择「重新授权并发布此版本」。分支同步使用 GitHub 的普通合并和预期 head。新 head 必须重新通过三项检查。若正文、归属、候选或内容规范发生变化，应重新审阅变更。仅创建 PR 的测试任务、已撤销的批准，以及写入结果未明的任务均不提供续期入口。

## 新文章与原子多文件发布

依据 [文章边界标准](../../ARTICLE_PLACEMENT_STANDARD.md)，一份新文章提案包含新 Markdown、manifest 与 anchors，按需要追加既有 Topic 关系和已有视图引用。文章级 canonical Topic 由构建自动派生，不重复注册。所有文件及准确 before/after 摘要绑定同一次审阅、批准、提交、PR 与部署核对。模型不能输出路径或整份元数据。

原有追加使用公开 receipt v1；新文章使用 v2。新路径通过 Git blobs/tree/commit 创建完整提交，核对后才更新受限分支并创建 PR；任何阶段结果不明均只读恢复，不重发公开写入。CI 独立拒绝旧分类、Topic 身份、关系、引用或旧文章条目的修改。部署后核对正文和登记文件摘要。

GitHub REST 固定使用受支持的 2022-11-28 版本，保留 merge_commit_sha 字段。#38 已修复此前合并结果无法确认的问题；#37 的真实追加已由 Owner 确认显示已发布。新文章上线与真实材料验收应另行记录，合成测试不替代真实发布验收。
