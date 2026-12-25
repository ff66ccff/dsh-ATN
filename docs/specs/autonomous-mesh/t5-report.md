Status: draft (2026-12-25)

# T5 观察边界报告

## 范围

- 工作树为 `E:\dsh-ATN-t5`
- 分支为 `feat/mesh-t5`
- DSH 夹具依赖锁定为 `0.4.0-alpha.1`
- 主仓 `E:\dsh-ATN` 未修改
- 本轮没有改白名单，没有改写历史归档，也没有用 CSS 隐藏未授权数据

本轮交付两层最小结果。集成夹具验证服务端过滤和撤权复核。客户端入口增加可选的只读 mesh tab。tab 只接受 `meshObserver.snapshot` 已投影的 contacts 和 reads，不读取原生 projection 中的成员、任务、正文或计数。

## 红灯提交

Commit `9c690a2d110eb517bbe7023870bf9cc928f36260`

```
test(mesh): add T5 observer and sidebar red fixtures [red]
```

红灯阶段的有效结果如下。

- `npm run typecheck` 通过
- `node --import tsx/esm --test tests/integration/mesh/observer.test.ts` 在夹具修正后作为服务端控制组通过 20/20
- `npm run test:client` 保留 6 个 T5 客户端失败
- 失败集中在生产入口没有 mesh tab、可见面板没有读取状态和迟到响应失效边界未实现
- 夹具中的导入和依赖版本可解析。不是缺文件或错误导入造成的红灯

## 最小实现

Commit `7985a323dd833665ae4fbe4a11fa89502e7eb0ec`

```
feat(mesh): add guarded read-only observer sidebar
```

实现文件为 `src/client/mesh/index.tsx`，并在 `src/client/index.tsx` 中以可选依赖接入。

客户端行为如下。

- 只有 `betterSidebar`、`sessions` 和 `meshObserver` 同时存在时才注册 tab
- tab id 固定为 `dsh-atn:mesh`，标题为 `协作`
- 只有当前 Session 的 `agentPreset` 为 `autonomous-mesh` 时可用
- 面板显示受控的受理事实和材料查阅事实
- 不显示正文、原生 projection、成员目录、受限计数或写入控件
- 隐藏、换 Session、撤权和断线都会清空当前行并使未完成请求失效
- 重连只重新读取当前 Session
- 旧响应由 generation 检查丢弃
- 不发送命令，不调用原始 RPC，不依赖 CSS 过滤

## 服务端边界实测

`tests/integration/mesh/observer-host.ts` 使用真实 DSH Typert Gateway、Remote decorator、Connection 的共享 `/api` handler 和严格参数描述。receiver 是 T5 测试夹具中的 `TypertRemoteService`，不是已经安装到生产 preset 的 `meshObserver` 服务。

| 场景 | 结果 |
| --- | --- |
| 本地 owner 通过 Typert invoke | 通过 |
| 本地 owner 通过共享 `/api` RPC | 通过 |
| Remote 方法的资源声明和 Gateway 预授权 | 通过 |
| remote origin | 返回 null |
| api origin | 返回 null |
| 无绑定 Peer | 返回 null |
| 旧 login epoch | 返回 null |
| Gateway 已放行但 principal 为受限 reader | 返回 null |
| 直接调用且没有 invocation | 返回 null |
| 猜测 ID、缺失 ID、同目录不同 workspace | 返回相同的 null |
| 撤根、撤目标 Session、撤联系成员 | 通过重新过滤 |
| 撤材料版本 | 通过重新过滤 |
| 异步读取期间撤 login、binding、root、material | 返回撤权后的结果 |
| 源记录是否被过滤过程改写 | 保持不变 |

过滤规则在返回前重新读取当前绑定。它同时核对 origin、principal、login epoch、workspace、cwd、root、run、目标 Session 和 root。contacts 需要双方 Session 仍被授权。reads 需要读取者 Session 和材料版本仍被授权。

这些测试证明了插件可控的授权过滤边界。它们没有证明真实网络登录、真实 API token、真实远程连接的物理来源证明。origin、binding 和 login epoch 在夹具中由受控 Peer 绑定提供。

## 客户端和 Sidebar 0.36

本轮没有设置 `SIDEBAR_PACKAGE_DIR`，所以当前 `npm run test:client` 的两个真实 Sidebar 0.36 用例都跳过，原因是需要提供 0.36.0 checkout。当前运行结果不能宣称真实 0.36 注册已通过。

已有 `.t5-ui-early.log` 记录了加载实际 0.36 registry 的早期结果。重复 ID 和注销后重挂测试通过。实际 tab 注册测试当时因生产入口没有 `dsh-atn:mesh` 而失败。随后本轮实现补上了该入口，但没有可用的 0.36 checkout 来复跑这个真实注册路径。

此前会话已经确认旧 Sidebar 0.36 在版本白名单处被拒绝。本轮没有放宽白名单，也没有把该宿主兼容性限制改成通过。

## 宿主限制和未测范围

以下能力没有在本轮实现或改写。

- DSH 0.4 session controller 的历史分页
- 固定 cursor 重读
- follow 首帧的合成正文和 projection 标记
- 真实生产 `meshObserver` Remote 绑定
- 真实登录、API token 和远程连接的来源证明
- 真实 Sidebar 0.36 checkout 下的注册、渲染、卸载和重挂
- 生产 profile 烟测

前会话已对历史分页、固定 cursor 重读、follow 首帧和旧 Sidebar 白名单限制留证。本轮只增加服务端过滤和 jsdom 展示边界，没有削弱这些宿主红灯，也没有用 skip 掩盖它们。

## 验证命令

```
npm run typecheck
```

通过。

```
node --import tsx/esm --test tests/integration/mesh/observer.test.ts
```

20/20 通过。

```
npm run test:client
```

129 通过，0 失败，2 跳过。跳过项是缺少 `SIDEBAR_PACKAGE_DIR` 的真实 0.36 用例。

```
npm run build
```

通过，生产客户端 bundle 生成成功。

```
git diff --check
```

通过。

项目级 `npm test` 的实测结果为 1391 项，1381 通过，9 失败，1 跳过。T5 observer 组全部通过。失败项来自既有 T1/T2 宿主原子性红灯和 claims audit 证据环境，项目脚本因此没有继续执行客户端套件。客户端套件已单独运行并取得上面的结果。未修改这些历史红灯。

## 结论

T5 现在有可复现的服务端授权过滤和最小只读 Sidebar 展示边界。服务端测试 receiver 仍是合规夹具，生产 preset 尚未提供真实 mesh observer Remote。Sidebar 0.36 的真实注册在本轮仍受本地缺少 checkout 和既有版本白名单限制，不能标记为通过。

