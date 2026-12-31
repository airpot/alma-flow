# Alma Flow

面向 Alma Desktop 的多智能体研发插件。用同一个入口配置团队，跟进需求验收、待决事项和交付记录。插件 ID 沿用 `alma-flow`，本地候选版 `3.1.0`，面向 Alma `0.4.3177` 及以上版本。

## 任务接续与回收

无需打开工作台。明确的项目接手或开发指令可自动创建首个统筹工作项。主对话先用 `ToolSearch` 查找 `plugin--alma-flow--work`，查询 `board`。已有自动计划时复用其项目、目标和版本。手工登记时先 `add` 首项，再用 `plan` 提交同一 `project`、`goal`、`version` 下的工作项 `ids` 和 `authorization`。按依赖顺序补齐 `add`。新增工作后更新清单。`terminalIds` 只列授权内确实结束的工作。

1. 主对话自办任务使用 `main`，以当前线程 ID 启动。派发任务使用已启用的角色 ID。`claim` 后，Task 首行填写 `flow-attempt=<本次认领号>`。如认领角色有误，尚未派发时用 `reassign` 提交目标角色、原因和授权，已认领的项需附原认领号，再重新认领。
2. 根据宿主回执核实实例及原始结果，核验通过再 `done`。用 `board` 查看 `dispatchIssue` 和待核项目。缺失回执时先核对原任务，禁止把自拟名称当实例。
3. 每条需追踪的长命令独立登记一个 `main` 工作项。在 Bash 的 `description` 第一行填写同样的标记，命令正文保持不变。用 `BashOutput` 核对 `board.jobs` 中的进程，按原工作项、版本、认领号、`bashId` 和证据提交 `ackJob`。若启动回执丢失且记录中没有 `bashId`，独立确认原进程已停止后才能省略该字段。未知终态须附证据并用 `reason=failed` 核销，再走失败对账。运行中的命令不得核销。
4. `board.continuity` 给出可派、待核、等待、阻塞、缺项和时长。优先处理不受阻的独立工作。已关联的阻塞读取最长 10 秒，有可派工作时改用非阻塞读取。`close` 要求计划完整、证据齐全、需求签收及命令回收完毕。

### 每一步必须有去向

所有角色及主对话均受相同约束。完成前先登记后继，让后继的 `depends` 指向前项。已有真实后继时可用 `route` 提交原项、版本、认领、授权和证据，`decision=link` 的 `sourceId` 指向后继。设计任务须接同版本、有授权的开发项。完成时查返回的 `ready`，同轮派出独立任务。

确实受阻时用 `decision=blocked`，附 `role`、`reason`、`next` 和未来的 `checkAt`。该依赖解除后才能继续，其他工作照常派发。已明确结束的交付可用 `decision=terminal` 并提供理由，设计范围仅交文档时另附 `scope=design-only`。仅填写下一步文字不能完成任务。

`done` 或 `reconcile` 补记完成时缺少去向会返回 `route_required`。后继被取消、换版失效或还有未解除阻塞时，`close` 会重新校验。`board.transitions` 和 `board.reviewQueue` 用于检查交接和取证。主模型普通文字结束仍由宿主管理，插件无法拦截所有文字回复。

自动计划为开发角色任务和原生后台 Bash 补充认领记录。手工计划仍需显式标记。自动识别使用当前消息中的开发意图和角色，范围仍由主对话核准。脚本内部脱离宿主的进程无法保证跟踪。
普通回复结束时，未收口的任务会留下断点，下一轮可查询 `board.entry`。

### 自动接续

发行包默认关闭。仅在本机用户明确授权承担后续模型调用费用后，才在插件存储目录配置 `relay-policy.json`，将 `daily` 设为 `true`（新目标）或 `existing` 列表登记目标。不要把本机策略随源码分发。自动接续不设次数、期限或金额上限。

既有目标登记 `owner`、`workspace`、`model`、`project`、`goal`、`version`、`origin` 和 `authorizedAt`。`origin` 使用授权时目标会话内最近一条本人桌面消息的完整编号。默认仅绑定指定目标；单独批准项目级继承后才可设置 `scope` 为 `project`。

插件约每 15 秒检查一次。原线程已结束或仅有绑定的后台工作时，有可核或可派任务即继续补位。原线程生成、发送或已有原生唤回时不插入新回合。无进展、计划关闭、暂停或显式撤回时不再追加。

用户消息不用固定词句判定。主对话模型按语义理解本人最新消息：明确停止、暂停接续、撤权或换目标时调用 `work` 的 `stopContinuation`；询问进度或抱怨并行不足属于原目标，继续补位。授权和已占用轮次随本机存储保留。

### 回执与复查

- `board.reviewQueue` 列出待核项目，`ready` 列出独立可派任务。`reviewer`、`nextCheckAt` 和 `diagnostics` 提供复查安排、停滞及授权诊断。
- 宿主后台通知仅触发取证。缺少完整退出回执时不判成功，不能只凭通知直接签收。
- 对多阶段后台任务，在 `main` 启动后、运行命令前调用 `stages` 并提交按顺序排列的 `ids` 和授权。每个阶段用 `phase` 记录原 `bashId`、认领号、版本、阶段名及独立证据。全部核查后再回收命令并完成工作项。
- 工作台的执行详情区分运行中、待取原件、待核查、待验收及已完成。首层进度继续以已验收需求为准。
- 本地管理配置不可提交到公共仓库。仅更新源码不会使其他电脑自动开启付费接续。

## 在另一台电脑安装

打开 Alma 桌面端，在「设置 → 插件」中使用 GitHub 安装入口（如果当前版本提供），填写仓库地址 `https://github.com/airpot/alma-flow` 并启用。仓库根目录就是插件，默认读取 `main`。无需安装 npm 依赖或运行构建命令。若找不到 URL 输入框，可按下面的方法直接调用本机 Alma 的安装接口。

### Windows PowerShell

先启动 Alma。以下命令使用本机默认端口，只在未安装同 ID 插件时下载。启用插件不会自动写入智能体配置。

```powershell
$base = 'http://127.0.0.1:23001/api/plugins'
$source = 'https://github.com/airpot/alma-flow'
$plugins = Invoke-RestMethod -Method Get -Uri $base -ErrorAction Stop
if ($plugins.id -contains 'alma-flow') { throw '本机已有同 ID 插件，请按更新说明处理。' }
$body = @{ sourcePath = $source } | ConvertTo-Json
$p = Invoke-RestMethod -Method Post -Uri $base -ContentType 'application/json' -Body $body -ErrorAction Stop
if ($p.id -ne 'alma-flow' -or $p.version -ne '3.1.0') { throw '已存在其他版本或安装结果不符，请检查插件管理页。' }
$enabled = Invoke-RestMethod -Method Post -Uri "$base/alma-flow/enable" -ErrorAction Stop
if ($enabled.status -ne 'enabled' -or $enabled.error) { throw '请在插件管理页核实启用结果和权限。' }
$enabled | Select-Object id,version,status
```

### macOS 或 Linux 终端

```sh
curl -fsS -X POST http://127.0.0.1:23001/api/plugins -H 'Content-Type: application/json' -d '{"sourcePath":"https://github.com/airpot/alma-flow"}'
```

在设置里确认 ID 和版本后启用。非默认端口请换成当地 Alma 的实际端口。不要把本机管理接口暴露给外网。以上接口依据 Windows 版 0.4.3177 核对，其他系统请先检查自己的版本与权限。

### 配置团队

1. 在项目里打开一条普通对话，点输入框工具栏的滑杆图标「Alma Flow · 设置与维护」。首次使用可先选「检查环境」。
2. 全新机器建议选「应用标准团队」并审阅变更。已有个性化角色时选「智能合并」。合并会保留没有由插件管理过的同名内置角色，所以只补齐缺失角色不一定得到完整的标准团队。也可选「仅使用插件」。
3. 选择「沿用本机模型」，或从目标电脑已启用的模型中分配。原方案中的三款模型都可用时才出现「沿用作者方案」。均衡、质量优先和经济分组只改变分配方式，实际价格与能力由已选模型决定。
4. 核对角色清单和协作开关，点「备份并应用」。不要同时编辑 Alma 设置。需要专项技能时，再次打开向导，选「安装或更新 8 个专项技能」。技能安装单独确认，模板已随插件提供。
5. 新建对话让角色设置生效。点击「开发进度」，再点「连接当前对话」。遇到身份不明或多个视图时，关闭其他视图后重试，也可使用手动连接。

如果工具栏不可见，可在 Alma 命令面板查找「设置与维护」，或在运行桌面端的电脑执行下列命令打开同一原生向导。命令会等你在桌面上操作。

```sh
curl -fsS -X POST http://127.0.0.1:23001/api/plugins/execute-command -H 'Content-Type: application/json' -d '{"commandId":"alma-flow.setup","args":[]}'
```

## 使用示例

在已有代码的测试项目中，可以这样交代目标。

> 在本地为报表增加按月份筛选，沿用现有权限。请做完独立验收，给出验证证据和未覆盖项，先不要推送。

主对话负责正式派单。按需使用项目统筹、产品需求、产品设计、产品决策、交互设计、软件开发、独立验收与交付、调研、运维，以及仅在明确要求时启用的规划和阶段验收角色。新电脑要先配置能使用工具的模型和可用的编码后端。插件不提供模型账号，也不会自行付费启动空闲会话。

- [团队配置](agents/profiles.json)包含 11 个角色和 9 条委派关系。个人指令、聊天、真实台账以及模型凭据均不随包迁移。
- [专项技能](skills)覆盖接手、需求、设计、审查、开发、验收、交付和恢复。[五份模板](templates)可复制到项目内使用。
- 工作台按模块展示产品能力。核齐并确认统计范围后才显示比例，验收与交付独立记录。旧任务、成本、重试和资源锁放在流程详情中。跨会话接手需双方确认。
- 主对话工具为 `plugin--alma-flow--work`。`status` 查当前工作，`board` 查看可派或待核的步骤，`overview` 读取当前线程快照。不会因子任务退出而自动验收。

## 更新、恢复与卸载

同 ID 再次安装不会覆盖旧版。从 GitHub 安装的版本优先使用 Alma 的插件更新功能。手动安装的 2.6 如果没有更新源，先停止派单，检查在途任务，备份插件目录及其独立存储，停用后将[发行版](https://github.com/airpot/alma-flow/releases)中的插件文件替换到原插件目录，再刷新并启用。确保只有一个 `alma-flow`，避免解压成重复嵌套目录。更新后重新打开设置进行合并预览。

卸载前先在向导中「恢复安装前的角色配置」，再「移除本插件安装的技能」。对已修改的受管角色拒绝强制覆盖，修改过的技能保留。最后在 Alma 设置里停用或卸载。直接删除插件不会自动撤销角色和个人技能，也不要手工清空项目数据。

## 权限与边界

- 工具注册、通知与当前对话身份用于工作台和协作。模型和团队检查通过本机管理接口完成。插件使用 `GET /api/settings` 的 `agents` 部分，确认后 `PUT /api/settings` 仅提交 `agents`。不改变全局默认模型或个人 SOUL。
- 文件读写及删除用于本机状态、临时文件、备份和经确认管理的技能。Windows 使用系统 `whoami` 与 `icacls` 限制本机备份目录权限。角色备份可能含自己的提示词，请勿公开。
- 设置向导使用本机锁、写前比对、写后回读。宿主没有条件写接口，仍应避免其他客户端同时修改配置。操作中断时先核实实际结果和插件存储中的 `team-private` 备份。若 `setup.lock` 残留，确认已无在途操作后才移走该目录。不要强制覆盖未知状态。
- 点击连接须在打开面板后 60 秒内完成，单次连接有效期 15 分钟。跨窗口返回数据加密。使用自己信任的本机环境。正式推送、合并、发布和项目数据导入均需各自的授权。

## 开发和验证

使用 Node.js 24，在仓库根目录运行 `npm test` 和 `npm run verify`。没有 npm 依赖。自动化覆盖隔离安装与恢复、角色漂移、任务恢复、验收、交付、窗口隔离及发行内容检查。假接口测试不等于在另一台真实电脑付费派单。

[变更记录](CHANGELOG.md) · [第三方组件](THIRD_PARTY.md)
