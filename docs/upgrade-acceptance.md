# 3.1.0 接续与核对验收范围

适用同一来源的桌面插件和独立仓库。仅对本人确认过的目标追加推理。桌面插件的授权文件不随包分发。

| 条件 | 预期行为 | 可复测文件 |
|---|---|---|
| ACCESS1 | 按主线程、工作区、原始消息、项目、目标、模型和版本绑定已有计划，无须重新建首项。24 小时内至多 8 次。默认不继承，选用项目范围时共享原期限及总额。单一隔离测试限 3 次和 30 分钟。 | `tests/existing.test.mjs`、`tests/autonomy.test.mjs`、`tests/handoff.test.mjs` |
| REVIEW1 | 校验命令编号和可信尝试。通知只能进入待核，不能因此完成业务。已声明阶段需分别核实。 | `tests/receipts.test.mjs`、`tests/jobs.test.mjs`、`tests/upgrade.test.mjs` |
| SLOTS1 | 独立就绪项优先。主线程生成、原生回调排队、暂停和停滞均受保护。重载同一回复不重复投递。 | `tests/schedule.test.mjs`、`tests/resume-host.test.mjs`、`tests/existing.test.mjs` |
| VIEW1 | 工作台区分待取原件、待核查、运行和验收，显示当前项目授权情况。已验收需求仍为进度主指标。 | `tests/review-panel.test.mjs`、`tests/view.test.mjs` |
| HANDOVER | 主控和 11 个角色必须关联有效后继、限时阻塞或明确授权的终点。正常完成与对账补记均校验。取消后继后重新核查。设计交付需与实施同版关联，独立的文档范围可单独结束。 | `tests/transitions.test.mjs`、`tests/design.test.mjs`、`tests/upgrade.test.mjs` |

验证实际效果时记录原始请求次数、真实子智能体重叠区间、自动回合来源、终态回收及剩余工作。隔离重载不等同于操作系统或宿主升级重启。未经授权禁止为验证重启真实服务。