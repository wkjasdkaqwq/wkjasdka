# Express + workerd + 本地 D1 隔离实验

**仅供本地测试，不是部署配置，也不是完整 API。不要部署该 Worker、使用 Tunnel 或连接任何远程绑定。** 源码可以保存在隔离 Git 分支中。本目录与现有健康检查 Worker 无关；不修改它，也不改变项目依赖或 lockfile。

## 运行

在仓库根目录执行：

```sh
bash script/cloudflare/api-migration-test/local-workerd/run.sh
```

需要 Linux、Node.js/npm、Python 3、`unshare`、`ip`，以及允许创建用户、网络和 PID 命名空间的环境。需要访问 npm 下载固定的 Wrangler `4.177.0` 与 Express `5.1.0`；依赖及 npm 缓存只安装在新建的 `/tmp/community-local-workerd.*`，不使用仓库中的 lockfile。下载时也使用空 HOME、空 npm 用户/全局配置和经过清空的环境。若命名空间不可用则直接失败，不回退到联网运行时。

脚本将入口、所需原始 ported 模块、它们引用的原始 interactions 文件和 `0001_initial.sql` **原样复制**到临时树；后续 Wrangler、workerd 和测试均在只有 `lo` 接口的独立网络命名空间内运行。PID 命名空间、进程组终止以及退出陷阱用于回收子进程，临时 HOME、状态、测试数据、依赖和日志随临时树删除。外部监护器使用 Linux 父进程死亡信号及父 PID 轮询，配合 `unshare --kill-child` 关闭命名空间进程；已单独验证向启动脚本发 `SIGKILL` 后运行中的服务退出。`SIGKILL` 等不可捕获事件仍可能遗留临时目录，需要根据启动时打印的路径人工清理；强杀监护器自身、系统崩溃等极端情况不能保证自动清理。测试不读取或继承 Cloudflare token、用户账号配置，也不启用遥测。

使用虚构的数据库 ID `00000000-0000-4000-8000-000000000001`、单独的本地配置和唯一的 `--persist-to` 临时目录。测试通过 `wrangler d1 execute DB --local` 先确认空库、执行 `0001_initial.sql`，再用本地 CLI 插入三个虚构 ASCII 用户与合成 token 的 SHA-256 哈希；CLI 还用于核验结果和撤销会话。没有通用 SQL HTTP endpoint，没有假认证或 seed 路由。`wrangler dev --local` 仅监听命名空间内的 `127.0.0.1:18787`，inspector 仅监听命名空间内的 loopback；端口 `3000` 是 Workers Node HTTP handler 的内部路由键，不是对外监听的端口。脚本不执行网络部署命令。

## 真实运行的代码及覆盖

`worker.mjs` 按 Cloudflare 官方模式使用 `import { env } from 'cloudflare:workers'`、`import { httpServerHandler } from 'cloudflare:node'`、`app.listen(3000)` 和 `export default httpServerHandler({ port: 3000 })`。绑定是 Wrangler 提供的本地 `env.DB`，而非手工实现的 D1 形状 mock。显式 readiness 检查只运行 `SELECT 1`，不负责迁移。所选候选模块直接挂在独立 Express 应用上，社区路由使用 `security-session.mjs` 的真实 session/registration guard。

- 未登录、未注册、错误或缺失 Origin，以及注册路径上 Community/Connect Origin 的特殊规则。`POST /api/community/register` **仅调用真实 guard 后返回 501**，不会注册或写库。
- 单独的 `/__local_only/account-guard` 只使用真实账户 guard，验证 Bearer 会话续期、cookie 和错误 Origin；它不生成会话，也不接受由请求指定的身份。验证两条独立 `Set-Cookie`、`HttpOnly`、`Secure`、`SameSite`、Domain 和 `Cache-Control: no-store`。
- 创建帖子、feed、重复点赞、评论、计数、头像为 null、本人隐藏帖子后本人可见而他人不可见/不可评论。
- 推送订阅未登录/未注册/错误 Origin 和无效 endpoint 的拒绝；保存及重放、跨账户删除 no-op、同 endpoint 重新绑定、删除及重放；撤销注册或来源会话后拒绝再次写入。CLI 查询检查实际数据库状态；删除走实际 D1 `batch()`。测试用的公钥、密钥和 endpoint 全是虚构值，`pushConfigured: true` 只是让此实验走保存分支，既不具备有效推送配置，也没有推送发送器。虽使用模块允许的推送服务域名格式，测试不会请求该地址。
- 两种 Community SSO 客户端的授权、错误 PKCE、回调、三条 Set-Cookie、session 状态和重放拒绝；手工组合合成 cookie 并访问内部路径，不经线上域名路由器或浏览器。注册状态分别检查已连接与未连接。
- 账户 handoff 签发、单次兑换、会话 cookie、重放拒绝，并确认兑换成功产生的账户 session 在来源会话登出后仍独立有效。格式正确但已消费的票据重放目前返回 503 而不是旧版 401。
- 账户 `/api/session` 和 `/api/logout` 的已授权、拒绝错误 Origin、会话失效、cookie 清除与关联 Community session/handoff 级联删除，确认不会注销另一个用户。

2026-12-24 完成运行，输出七项 `PASS` 和 `ALL LOCAL WORKERD/D1 CHECKS PASSED`；服务进程已退出。此前运行的版本为 Node `v22.23.4`、Wrangler `4.177.0`、workerd `1.20261217.1`、Express `5.1.0`。Wrangler 顶层版本固定，临时安装的传递依赖不通过项目 lockfile 锁定，因此后续运行的具体 workerd 版本仍应核对。

## 边界与风险

这只证明本地 workerd 的 Node HTTP 适配、选定路径及 Wrangler 本地 D1 的所测行为；**不能证明远程 D1/Cloudflare、真实登录/SSO/注册、真实推送、完整 API、浏览器实际 cookie 策略或生产部署可用**。也未证明 guard 之后、数据库写入之前发生撤销时的并发竞态、远程事务/故障/回滚语义、吞吐或多地域一致性。没有启用 `identityComparisonVerified`，未验证 PostgreSQL 的排序/大小写与 D1 对等或国际化身份，没接真实头像存储；合成数据不能替代生产数据迁移审计。

本地实验重现了同一推送 endpoint 的跨账户最后写入者重新绑定行为；这可能造成隐私风险，部署前须单独安全/产品评估。其他模块注释中的约束、会话撤销竞态及缺失的组件仍需审查。

官方文档：[Express on Workers](https://developers.cloudflare.com/workers/tutorials/deploy-an-express-app/)、[Node HTTP 与 httpServerHandler](https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/)、[D1 Wrangler 命令](https://developers.cloudflare.com/d1/wrangler-commands/)。Node HTTP 服务器要求 `nodejs_compat`；本实验的 compatibility date `2025-09-01` 启用服务器侧兼容性。官方文档中的部署/远程步骤不适用于本实验。
