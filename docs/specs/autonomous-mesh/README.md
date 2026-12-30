Status: draft (2026-12-25)

# 自治协作出站审计

[机器地图](egress-map.json) 对照 [规格 §4.3](spec.md)、[T1 复现](t1-admission.md)、[T2 结果](t2-report.md) 和 [宿主审查](review.md)。收尾统计见[出站地图收尾报告](egress-map-report.md)。**整轮拒绝仍有可见副作用，生产 Mesh 保持关闭。** 所有统计从地图计算。校验命令成功只确认清单完整性和锚点一致性。

## 此次负例复跑

基线 `3918dfe`，Windows，Node 24.19.0，npm 11.17.0。根依赖复用本机安装的副本，根目录 `npm ci` 被旧 `dsh-opencode-go` 与预发布 `schemastery` 的 peer 冲突阻塞。另按 [独立夹具锁](../../../tests/integration/mesh/package-lock.json) 安装 DSH 0.4.0-alpha.1，使用合成模型。下列测试共 17 项，11 通过、6 失败、0 跳过，退出 1。

- T1 组合未读的 `events` 出现 19–27 号事件，泄漏探针命中 frames、events、files、stream 和 recipient。9 个原始块、11 帧、1 次工具派发。仅文字与仅参数也失败。隔离的 guard、finish、buffer-first、buffer-cause 证据沿用 T1 报告，未将这次普通复跑当作这些探针的第二次实测。
- T2 未读发送的 B 在两条 user/message 后依次出现 request/header、request/context、assistant/message、tool/call、tool/result，随后又开一步。实际请求 2 次，发送 0 次。这里只证明请求事件已写入，未断言具体头值泄漏。
- T2 冷恢复撤权仍观察到一条 B → A 消息。另一撤权重放用例中，A 的请求含旧材料 2 次，预期 0 次。未检查远端网络。

已有根测试依赖时，可独立复现以上失败。以下命令与清单校验分开运行。

```powershell
npm ci --ignore-scripts --prefix tests/integration/mesh
node --import tsx/esm --test --test-concurrency=1 "tests/integration/mesh/*.test.ts"
```

## 校验地图

从仓库根执行。只用 Node 24 内置模块和仓库的 [旧通道常量](../../../conformance/index.mjs)，不需要安装 npm 包。默认在仓库 `upstream/` 下读取两个检出。独立 worktree 可指向共享的只读上游目录。

```powershell
$env:MESH_UPSTREAM_DIR = 'E:\dsh-ATN\upstream'
git -C "$env:MESH_UPSTREAM_DIR/deepseek-harness" rev-parse HEAD
git -C "$env:MESH_UPSTREAM_DIR/DSH-better-sidebar" rev-parse HEAD
node --test scripts/verify-mesh-egress.mjs
git diff --check
```

本次核对 DSH `master` 与 `dsh-v0.4.0-alpha.1` 同指 `e018ed8b99`，Sidebar `main` 为 `3116c5f3`（0.36.0）。完整 SHA 在 `revisions`。脚本离线核验被引用文件，不访问 Git 元数据或追踪其他源文件。切换版本时需另外核对远端引用和本地 HEAD。缺检出、错行、符号缺失或内容摘要不符均失败。

## 读法与边界

- 每行以稳定 `id` 表示一个可观察的发布点、效果或访问边界。方向和载荷见 `direction`、`data`。同次调用的日志、回调、网络头与正文可以分别失守，分行计数。一次传播在多处留下的痕迹不能当作多次实验、独立证据或额外请求。
- `sites` 使用 `项目:相对路径:行号#符号`，行号从 1 起。首项是唯一定位点，后续是调用链或关联分支。检查该行完整词元，可为方法、字段或事件名。对拟议 observer 仅列真实宿主和客户端接入点。检查不做 TypeScript 类型解析或调用可达性证明。
- `phase` 的 before、stream、response、dispatch、failure、settlement、read、async 分别指请求前后但响应尚未到达、流中、响应组装、工具或协作派发、错误、结算、独立读取、异步旁路。`timing` 给出相对裁决顺序。默认循环没有整轮提交点。
- `risk.body / metadata / count` 分别考虑未授权正文、标识或状态、条数或次数。`possible` 表示可能，`none` 限定于所列字段，`unknown` 强制标为 unverified。任何行还需比较错误、响应有无、顺序、延迟、超时和重放裁决。
- `control.plugin` 取 yes、partial、no，指插件对这一出口的事前阻断能力。`disable` 指可通过开关或在隔离组合中不装该可选服务裁掉对应入口。`atomic` 指启用时需宿主在生效点提供整轮暂存或不可撤回派发前的独立授权。false 的读路径仍须验证已提交来源和当前读者。`limit` 说明具体限制。开关存在不代表已关闭，关闭单个出口不证明其他出口安全。
- `proven` 专指 `negative` 中已有证据的**失败现象**，范围限于对应夹具和观察点。附带的待测变体不继承证据。`static` 只有源码路径。`unverified` 缺实际接线、传输或运行条件证据。后两类的 `negative` 是待执行的反例，`evidence` 必须为 null。三类均不能签署安全通过。
- `legacy` 仅把 [V2 的 14 个名称](../../../conformance/README.md) 映到需要复核的载荷路径。多对多引用不增加通道数。propose、vote、renew 在 Mesh 中可由消息表达。必须另跑旧 API 的 held/unheld 契约，不由新路径推断旧功能可用。

## 更新流程

1. 固定待审的两个上游提交和夹具版本。从入口追到最终观察者，核对正常、失败、中断、重试、撤权、重启及卸载，尤其检查新增的提供方扩展、自动结算和导出路由。触发网络的验证只使用隔离接收端及合成标记。
2. 在 [校验脚本](../../../scripts/verify-mesh-egress.mjs) 的 `required` 追加新边界或写一个应被拒绝的变体，先留红灯。保留原有 ID，只有出现独立观察点才另开行。补足地图字段、主锚点、关联锚点及旧分类引用。
3. 有负例运行记录后才可升级为 proven。用 `文件名:行号` 指向审计目录内可复核的报告，并在 `observations` 限定原文标记与能支持的通道。版本或观察条件变化时先重新审查证据，不能沿用无关用例。保留原始报告。
4. 脚本中的 `bindingsDigest` 独立固定通道 ID、有序源码锚点和旧通道对应关系。修改定位或映射时先检查差异，按失败信息更新脚本中的期望摘要。已确认的负例撤销或降级也必须显式复核 `observations`。
5. `sourceDigest` 为两个项目名及提交号、按键排序的全部引用文件名和完整内容的 SHA-256，CRLF 统一为 LF。若内容有变化，先审查源文件差异和行号，再用校验失败信息中的实际摘要更新。复跑直到清单与反向测试通过，检查 diff，单独报告仍失败的宿主用例。
