Status: approved (2026-12-06)

# CCE Mesh 最终审查记录

## Spec & Architecture

最终双视角审查发现的阻塞项均已闭环：

- 模型入口：新增五个 `cce_*` 工具、`agent/pre-step` 预算闸门和真实 preset-flow 测试。
- 重启恢复：Journal/Runtime 支持 restore，adapter 从 `plugin:cce/event` 恢复并校验连续前缀。
- Session 隔离：CceService 按 root Session 维护独立 journal/evidence/runtime/adapter。
- 依赖 DAG：Market claim 强制依赖为 accepted/settled。
- 客户端：`cce/events` 增量传输、断档重取、空快照持续轮询和顶栏 Modal 回退。
- 模型可见性：`cce_status` 仅返回 observe 授权的 Mission/Contract/Budget 摘要；publish labels 由宿主在授权后派生。

复核结论：原 P0/P1 全部闭环，未发现剩余阻塞项。

## State, Security, Reliability & UX

已闭环项：

- Remote missing/unauthorized 统一 `unknown-resource`。
- Parent capability lineage 撤销、过期与 epoch 失效覆盖 descendant。
- 提交后 mirror/liveness 失败统一 `committed-unknown`。
- Settlement 只接受显式 provider usage，缺失时转 unknown。
- 空 snapshot 从 cursor 0 持续轮询，首个事件批次以 `emptySnapshot()` 应用。
- 客户端保持 permission-denied 清空、visible/ref-count abort、stale/error/retry 与键盘焦点。

复核结论：原 P0/P1 全部闭环，未发现剩余阻塞项。

## 第二轮：真实 Profile 与性能

- 真实 DSH `0.2.3-alpha.4` Profile：安装、合成、启动、ATN/CCE preset 与 CCE 预算结算全部通过；既有 225 行配置未被覆盖。
- 上游缺口：`dsh-better-sidebar@0.34.0-alpha.3` 在 DSH 0.2.3 上因 `dsh-session/surface` 子路径缺失无法激活；插件保持可选 peer 与顶栏回退。
- Journal copy-on-write：N=128 P95 上 claim 4.23x、publish 4.68x、reserve 4.80x；mission.create 1.32x；snapshot/replay 未变。
- Mission 状态改为 Contract 状态的纯投影（open -> executing -> verifying -> settled / failed），由单元测试与重放一致性覆盖。
- 真实工具链端到端 DAG：依赖未验收的 Contract 无法 claim；宿主验收后才可合并；三个 Artifact 内容寻址入库，Mission 最终 settled。
- CCE 固定工具 schema 3,122 字节（ATN 6,303），并有 `<= 3,600` 的回归上限。
- Phase 2 成本/质量门协议已写入 spec.md §6；因无凭据且未获付费授权，**尚未执行任何真实模型运行**。
- 第三轮优化：事件游标读取 0.4003 → 0.0043 ms P95（93×）；适配器快照按日志版本缓存重放（命中约 0.23 ms vs 1.05 ms），并有原型计数测试证明只重放一次。
- 只读视图 `view()`：16,384 Contract 时对拷贝快照 1,247×（仅观察路径）；写路径实测上限 <2×，不投入 HAMT。
- 确定性模糊测试（5 seed × 80 步）覆盖重放一致、哈希链、Mission 派生、视图一致与拒绝原子性。
- CCE 等预算臂脚本化预跑打通，真实模型运行只需替换 adapter。

## 验证

- 类型检查通过。
- 单元测试 443/443。
- 客户端 36/36。
- CCE integration 56/56。
- 全量回归 777 项，776 通过；唯一失败为 AGENTS 已知历史归档分类差异。
- 生产构建、tarball、Sidebar 发布声明/真实 registry、干净锁文件安装与 `npm audit`（0 vulnerabilities）通过。
