# Alma Flow

面向 Alma Desktop 的多智能体研发插件。用同一个入口配置团队，跟进需求验收、待决事项和交付记录。插件 ID 沿用 `alma-flow-v2`，当前发行版 `3.0.0`，面向 Alma `0.4.3177` 及以上版本。

## 在另一台电脑安装

打开 Alma 桌面端，在「设置 → 插件」中使用 GitHub 安装入口（如果当前版本提供），填写仓库地址 `https://github.com/airpot/alma-flow` 并启用。仓库根目录就是插件，默认读取 `main`。无需安装 npm 依赖或运行构建命令。若找不到 URL 输入框，可按下面的方法直接调用本机 Alma 的安装接口。

### Windows PowerShell

先启动 Alma。以下命令使用本机默认端口，只在未安装同 ID 插件时下载。启用插件不会自动写入智能体配置。

```powershell
$base = 'http://127.0.0.1:23001/api/plugins'
$source = 'https://github.com/airpot/alma-flow'
$plugins = Invoke-RestMethod -Method Get -Uri $base -ErrorAction Stop
if ($plugins.id -contains 'alma-flow-v2') { throw '本机已有同 ID 插件，请按更新说明处理。' }
$body = @{ sourcePath = $source } | ConvertTo-Json
$p = Invoke-RestMethod -Method Post -Uri $base -ContentType 'application/json' -Body $body -ErrorAction Stop
if ($p.id -ne 'alma-flow-v2' -or $p.version -ne '3.0.0') { throw '已存在其他版本或安装结果不符，请检查插件管理页。' }
$enabled = Invoke-RestMethod -Method Post -Uri "$base/alma-flow-v2/enable" -ErrorAction Stop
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
curl -fsS -X POST http://127.0.0.1:23001/api/plugins/execute-command -H 'Content-Type: application/json' -d '{"commandId":"alma-flow-v2.setup","args":[]}'
```

## 使用示例

在已有代码的测试项目中，可以这样交代目标。

> 在本地为报表增加按月份筛选，沿用现有权限。请做完独立验收，给出验证证据和未覆盖项，先不要推送。

主对话负责正式派单。按需使用项目统筹、产品需求、产品设计、产品决策、交互设计、软件开发、独立验收与交付、调研、运维，以及仅在明确要求时启用的规划和阶段验收角色。新电脑要先配置能使用工具的模型和可用的编码后端。插件不提供模型账号，也不会自行付费启动空闲会话。

- [团队配置](agents/profiles.json)包含 11 个角色和 9 条委派关系。个人指令、聊天、真实台账以及模型凭据均不随包迁移。
- [专项技能](skills)覆盖接手、需求、设计、审查、开发、验收、交付和恢复。[五份模板](templates)可复制到项目内使用。
- 工作台按模块展示产品能力。核齐并确认统计范围后才显示比例，验收与交付独立记录。旧任务、成本、重试和资源锁放在流程详情中。跨会话接手需双方确认。
- 主对话工具为 `plugin--alma-flow-v2--work`。`status` 查当前工作，`board` 查看可派或待核的步骤，`overview` 读取当前线程快照。不会因子任务退出而自动验收。

## 更新、恢复与卸载

同 ID 再次安装不会覆盖旧版。从 GitHub 安装的版本优先使用 Alma 的插件更新功能。手动安装的 2.6 如果没有更新源，先停止派单，检查在途任务，备份插件目录及其独立存储，停用后将[发行版](https://github.com/airpot/alma-flow/releases)中的插件文件替换到原插件目录，再刷新并启用。确保只有一个 `alma-flow-v2`，避免解压成重复嵌套目录。更新后重新打开设置进行合并预览。

卸载前先在向导中「恢复安装前的角色配置」，再「移除本插件安装的技能」。对已修改的受管角色拒绝强制覆盖，修改过的技能保留。最后在 Alma 设置里停用或卸载。直接删除插件不会自动撤销角色和个人技能，也不要手工清空项目数据。

## 权限与边界

- 工具注册、通知与当前对话身份用于工作台和协作。模型和团队检查通过本机管理接口完成。插件使用 `GET /api/settings` 的 `agents` 部分，确认后 `PUT /api/settings` 仅提交 `agents`。不改变全局默认模型或个人 SOUL。
- 文件读写及删除用于本机状态、临时文件、备份和经确认管理的技能。Windows 使用系统 `whoami` 与 `icacls` 限制本机备份目录权限。角色备份可能含自己的提示词，请勿公开。
- 设置向导使用本机锁、写前比对、写后回读。宿主没有条件写接口，仍应避免其他客户端同时修改配置。操作中断时先核实实际结果和插件存储中的 `team-private` 备份。若 `setup.lock` 残留，确认已无在途操作后才移走该目录。不要强制覆盖未知状态。
- 点击连接须在打开面板后 60 秒内完成，单次连接有效期 15 分钟。跨窗口返回数据加密。使用自己信任的本机环境。正式推送、合并、发布和项目数据导入均需各自的授权。

## 开发和验证

使用 Node.js 24，在仓库根目录运行 `npm test` 和 `npm run verify`。没有 npm 依赖。自动化覆盖隔离安装与恢复、角色漂移、任务恢复、验收、交付、窗口隔离及发行内容检查。假接口测试不等于在另一台真实电脑付费派单。

[变更记录](CHANGELOG.md) · [第三方组件](THIRD_PARTY.md)
