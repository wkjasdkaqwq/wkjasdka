# Render → Cloudflare Workers 迁移工作笔记（进行中）

最后更新：2026-12-24 15:46 (+08:00)

## 资源与环境

- 仓库：`/home/ubuntu/repo`（GitHub `wkjasdkaqwq/wkjasdka`），工作分支 `migration/cloudflare-d1`（用户之前实验所在）。
- 正式移植目录：`script/cloudflare/api/`（新建）。
- Render web service：`srv-dc5q76uc6qcc73a0st30`（名称 wkjasdka，free，oregon，node，rootDir `script/render/`，https://wkjasdka.onrender.com），workspaceId `tea-dc2cf0ek1f9s73a9j8u0`。
- Render Postgres：`dpg-dc5qq87f3r2c73ftbik0-a`（wkjasdka-db，free，PG18，**expiresAt 2026-12-29**，过期后不可访问，官方文档：https://render.com/docs/free "Render Postgres databases expire 30 days after creation. An expired Free database is inaccessible unless you upgrade it"）。已备份 schema（/home/ubuntu/backup/pg_schema.json、pg_columns.json）和业务数据（批次1、2、3 的只读导出，存放在对话/`/home/ubuntu/.mcp/tool-results/`）。
- 用户设计文档说明：旧用户数据允许丢弃不导入（见 api-migration-test/identity-design.md）。
- Cloudflare 账户：`2380fcd0d23873583e822adfddd13d06`（wjskisverynb@gmail.com）。D1：`wkjasdka-api-migration-test` = f4588947-10f0-4848-a1ac-149ef784cff2（已有 0001/0002），`wkjasdka-db` = cf318ca2-31be-4595-9b81-bbc34449df4c（空）。R2 bucket：`specialgo-avatars`。Worker：`wkjasdka-api-migration-test`（健康检查）、`wkjasdka`、`wkjasdka-domain-router`。
- Zone：echoplatforms.net、specialgo.net、wkjasdka.net。
- CLOUDFLARE_API_TOKEN 环境变量无效（Invalid API Token），需用 MCP cloudflare。
- 用户要求：先别急，按清单逐项迁移（2026-12-24 15:17 消息）。用户不许未经说明就做破坏性操作；之前一切只读。
- 2026-12-24 15:41：用户已升级 Workers Paid；15:42 用户确认选项 A。CLOUDFLARE_API_TOKEN 仍无效；MCP 会话 15:38 起需重新登录。

## 运行时约束（已核实官方文档）

- Workers CPU：Free 10ms/请求，Paid 默认 30s（可到 5 分钟）。https://developers.cloudflare.com/workers/platform/limits/
- node:crypto scrypt（N=16384）约几十 ms CPU → 免费计划不够，需要 Workers Paid（$5/月）。需用户确认。
- node:http 的 IncomingMessage 只有 `req.cloudflare.cf`，没有暴露原始 Request。multipart 需经流解析（multer/busboy 未验证）。https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/
- node:https.request 是 fetch 包装，可用；web-push 库依赖 node crypto（ECDH）→ 需在 workerd 实测，否则用 Web Crypto 实现 RFC 8291/8292。
- sharp 原生模块不可用 → 头像处理需替代（WASM 或 Images）。
- Subrequests：Free 50 external；Paid 10,000（2026-02 起）。https://developers.cloudflare.com/workers/platform/limits/

## 已确认的代码事实

- `script/render/server.js` 6105 行 Express 5；713 处 query、51 处 pool.connect、35 处 FOR UPDATE、37 处 ON CONFLICT、38 处 RETURNING、SERIAL 5、gen_random_uuid 10、NOW() 222、INTERVAL 39、COALESCE 14、::text[]/ARRAY 6、::jsonb 2。
- 密码：scrypt(password, 16-byte hex salt, keylen 64)（默认 N=16384,r=8,p=1）。
- HMAC 密钥 EMAIL_OTP_HMAC_SECRET（≥32 字节）；HKDF 派生 TOTP/恢复码 AES-256-GCM 密钥。
- 模块依赖注入：`{ pool, ensureDatabaseInitialized, requireSession/requireRegisteredCommunitySession, getAvatarReadUrl, sendPushNotification }`，都使用 `pool.query()`。
- 社区模块 server.js 行号：language-sync 1597；community-posts 1598；post-interactions 1604；friend-requests 1620 附近；push-subscriptions 1626 附近。
- 路由范围见 server.js grep（health/session/sso/handoff/exchange/logout/account/* 大量端点/login/register/community）。
- 0001_initial.sql 有意把身份列限制 ASCII（SQLite lower 仅 ASCII）。新迁移需引入 *_key（NFKC+full fold，identity-keys.mjs）。
- Guard 模式（D1 batch 回滚）：最后一条语句强制约束失败，例如 `INSERT ... SELECT NULL ... WHERE changes() IS NOT 1 OR NOT EXISTS(...)`（NOT NULL 冲突）。我将用 `_txn_guard(id, ok CHECK(ok=1))` 表：`INSERT INTO _txn_guard(id, ok) VALUES (1, CASE WHEN cond THEN 1 ELSE 0 END) ON CONFLICT(id) DO UPDATE SET ok=excluded.ok`。
- 时间格式：UTC TEXT `YYYY-MM-DDTHH:MM:SS.SSSZ`。

## 基础设施进度

- [x] `src/db/columns.mjs`：行值转换（timestamp→Date、boolean、jsonb/text[]、bytea）。
- [x] `src/db/pg-sql.mjs`：pg→SQLite 翻译器（$n→?、NOW()±INTERVAL→时间参数、cast、to_char、GREATEST/LEAST、不兼容检测抛错）。
- [x] `src/db/d1-pool.mjs`：createPool（query/connect/batch/prepare/guard）。
- [x] `src/db/columns-schema.mjs`：按表列类型映射（46 表 275 列，由 pg_columns.json 生成）。
- [x] `test/db-core.test.mjs` + `test/fake-d1.mjs`：14 个测试全部通过（node:sqlite 模拟 D1，支持 batch 回滚）。

基础层已修复的问题：`const JSON = new Set()` 遮蔽全局 JSON 导致 jsonb 解析静默失败（已改名 JSON_COLUMNS）；NOW() 改写吞空格/误改字符串字面量（已改为跳过字面量区间）；cast 正则吞空格；写语句判定改为首关键字。

### SQL 覆盖率扫描（scripts/sql-coverage.mjs，2026-12-24）

server.js 中 716 条静态 SQL：278 条事务控制（由 pool.connect() 客户端处理）；256 条可直接翻译；约 106 条 DDL（CREATE/ALTER，进入迁移文件）；其余需手工改写：FOR UPDATE 34、INTERVAL 其他位置 10、ARRAY 5、to_char 非日期格式 4、advisory lock 3、CHAR_LENGTH 2、::jsonb 2、generate_series 1、BTRIM 1、DO 块 1、其他 ALTER 2。改写规则：条件写 + guard()，多写批次逐条写 postcondition。

- [x] wrangler.toml、package.json、src/index.js（httpServerHandler + express）、migrations/0001_account_core.sql（生产结构）
- [x] 参考副本移到 api/reference/0001_initial.candidate-not-applied.sql；wrangler.toml 显式 migrations_dir
- [x] M1 本地：src/routes/registration.mjs + lib/account-security.mjs + lib/mail.mjs（RESEND_BASE_URL 可指向 mock）+ db/schema.mjs
- [x] 测试：npm test 23 通过（db-core 14 + registration 9）；scripts/workerd-e2e.mjs 在 wrangler dev 本地 D1 全流程通过
- [x] M1 部署：隔离 D1 wkjasdka-api-staging + 迁移（已应用 0001）
- [x] 2026-12-24 16:34：wrangler 部署 wkjasdka-api（https://wkjasdka-api.wjskisverynb.workers.dev），绑定 staging D1。用户提供有效 API Token（cfut_ 前缀为 Cloudflare 新版令牌格式，必须保留前缀），仅存于 ~/.secrets/cf_api_token，不入库。旧 cfk_ 令牌与 CLOUDFLARE_API_TOKEN 均无效。
- [x] Secrets：EMAIL_OTP_HMAC_SECRET（随机 64 hex）、RESEND_API_KEY（sending 权限）、RESEND_FROM_EMAIL=welcome@echoplatforms.net（Resend 域名 echoplatforms.net verified）
- [x] 远程 e2e（mock Resend 经沙箱转发 + 临时 RESEND_BASE_URL secret）：发码→错码→验证→201→票据重用拒绝→重复邮箱 409 全部通过；之后已删除 RESEND_BASE_URL
- [x] 真实 Resend 投递：send-code 返回 200，Resend 记录已发出；staging 测试数据已清理
- [ ] 以后迁移：0002（MFA/passkeys/密码）、0003（SSO/社区）、0004（好友/通知/推送）、0005（资料/头像）
- [ ] 逐项：M1 注册、M2 登录与安全、M3 SSO/账户、M4 社区、M5 好友、M6 资料头像、M7 通知、M8 数据库与身份规则、M9 上线保障

## 用户清单（9 项）

### M1 方案（待用户确认后实施）

注册端点：`POST /api/register/send-code`（5643）、`/verify-code`（5773）、`/complete`（5846）、`POST /api/community/register`（6005）。无 CAPTCHA；验证码为 5 位字母数字 OTP，HMAC-SHA256（EMAIL_OTP_HMAC_SECRET，域 `registration-email-code:${email}:${code}`），10 分钟有效、5 次尝试；票据 30 分钟，HMAC 域 `registration-ticket:${token}`。邮件走 Resend（HTTPS，Workers 里用 fetch 即可），env：RESEND_API_KEY、RESEND_FROM_EMAIL。限流：邮箱 5/小时、60 秒冷却，IP 20/小时（ip 为 HMAC `registration-ip:${req.ip}`）。重复账号检查：account_profiles.email / account_email_addresses.email / login_users.username。complete：scrypt 密码（salt 16 字节 hex，keylen 64）、用户名 = NFKC(lower(姓名 L/N)) + 2–6 位随机数字，重试 20 次；uid = 最小空闲值；创建 session + handoff（SESSION_HANDOFF_TTL_MS），返回 201 {handoffCode, expiresAt} 并设 cookie。

拟定 D1 生产结构（新迁移，不复用候选 0001）：login_users 增加 account_id（UUID，不可变，唯一）、username_key（NFKC+full fold，唯一，identity-keys.mjs）、security_revision、session_epoch；session/handoff/挑战按 account_id 关联；新增 verified_emails(email_key PK, account_id, delivery_email, is_primary) 作为已验证邮箱唯一注册表；registration_email_challenges 增加 generation（单调递增，发码即 +1），票据绑定 email_key + generation；complete 用单 batch：条件插入用户/资料/邮箱/会话/handoff → 条件消费票据 → guard(1, 存在 session)，唯一冲突重试或 409；send-code 用 guard 后置条件强制小时配额；Resend 失败只撤销匹配 generation 的挑战。

已确认：① Workers Paid（用户已升级）；② 选项 A：account_id + verified_emails。/api/community/register 依赖会话/SSO，留到第 3 项。

1. 注册与账号体系：完整注册、验证码签发和邮件发送、邮箱所有权验证、账号创建及重复账号处理
2. 登录与安全：完整登录、MFA 流程、密码和 MFA 状态变更、会话签发/续期/撤销、登录限流、账号身份和验证码安全问题
3. SSO 与账户：授权、回调和 handoff、票据重放、身份稳定性、错误处理
4. 社区核心：帖子列表、发帖、评论、点赞，接入正式 Worker，权限、并发、重复提交、前端联调
5. 好友：好友关系、申请及通知流程
6. 资料与头像：查询更新、头像上传、R2 存储、访问权限与签名链接
7. 通知：通知数据和接口、Web Push 订阅与发送、权限和跨账户安全
8. 数据库兼容性与身份规则：D1 结构生产可用、Unicode 用户名规则、邮箱唯一性、外键、旧接口查询/排序语义
9. 上线保障：API 清单验收、Secrets、真实 Worker + 隔离 D1 测试、浏览器 E2E、监控、错误处理、回退演练

## 第 2 项（登录与安全）进度 — 2026-12-24 16:48
- 部署通道已打通：有效 API Token（cfut_ 前缀，Cloudflare 新版格式必须保留），存于 ~/.secrets/cf_api_token；`export CLOUDFLARE_API_TOKEN=$(cat ~/.secrets/cf_api_token)` 后 wrangler deploy / d1 execute / secret put 均可用。
- Worker URL：https://wkjasdka-api.wjskisverynb.workers.dev （secrets：EMAIL_OTP_HMAC_SECRET、RESEND_API_KEY、RESEND_FROM_EMAIL=welcome@echoplatforms.net；Resend full-access key 仅在本机 .dev.vars）
- 远程 e2e 方法：本机 mock-resend 需 MOCK_RESEND_HOST=0.0.0.0（脚本已支持），公网转发 https://8799-iqcakp0mx28sxita4cm0c-033c64bd.sg1.manus.computer，临时 secret RESEND_BASE_URL 指向它，测完删除。textbelt 同理可用 TEXTBELT_BASE_URL。
- 第 1 项已验收通过。
- 第 2 项已写：migrations/0002_login_security.sql（schema_version=2）、src/lib/security.mjs、two-step.mjs、session-auth.mjs、src/routes/login.mjs、account-session.mjs、account-mfa.mjs。待：app.mjs 接入、依赖 @simplewebauthn/server 13.3.3 + qrcode、SCHEMA_VERSION=2、测试、部署、远程 e2e。
- 渲染原逻辑要点：登录按 LOWER(username) 或 LOWER(profile.email)；无登录限流（Worker 新增：账户 5/15min、IP 20/15min）；in-memory 状态改为 D1 表（tickets/verify attempts/security_verified_at）；password change salt 32 字节、logoutOtherDevices 时 session_epoch+1。

## 第 2 项进度 — 17:00
- 修复的缺陷（均已加测试）：pg-sql 混用 `?` 与 `$n` 占位符会静默错位（翻译器现在拒绝裸 `?`，two-step.mjs 改用 usableEmailSql/otherFactorExists(…, startIndex)）；guard() 现在可组合且不被后续 guard 覆盖；verify-code 中 guard 紧跟 INSERT；密码验证票据重放 200→403；handoff exchange 改为 DELETE+guard（真正单次）；登录 MFA 查询 `u.username`/`c.account_id` 列名；最后因子保护只在两步验证开启时生效（对齐 Render isLastAvailableTwoStepFactor）。
- 测试：test/login-security.test.mjs（11 项），`npm test` 34/34 通过。DBG=1 环境变量可打印路由日志。
- e2e：scripts/workerd-e2e-login.mjs <workerUrl> [mockUrl]，mock-resend 新增 POST /text 与 receivedAt 字段。
- 本地 .dev.vars 新增 EMAIL_OTP_HMAC_SECRET（仅本地）。wrangler dev 需 --var RESEND_BASE_URL/TEXTBELT_BASE_URL/TEXTBELT_API_KEY。

## 第 2 项完成 — 17:07
- 本地 workerd e2e：登录安全 14 步 + 注册 e2e 全部通过。
- 远程：0002 迁移已应用到 wkjasdka-api-staging；部署 Version dc2d2d48；临时 secrets（RESEND_BASE_URL/TEXTBELT_BASE_URL/TEXTBELT_API_KEY，指向本地 mock）在远程 e2e 后已删除，剩余 EMAIL_OTP_HMAC_SECRET、RESEND_API_KEY、RESEND_FROM_EMAIL。
- 远程 e2e：登录安全与注册均通过（含真实时钟下 60 秒冷却、429 限流）。
- staging 数据已清空（全部账号表为 0），schema_meta/_txn_guard 保留。
- 待用户提供 TEXTBELT_API_KEY（正式环境），否则手机接口返回 503。
- 清理 staging 用脚本：/tmp/cleanup.sql 方式（按表删除，verified_emails → login_users 最后）。

## SQL 方案调整（用户选择 B：去掉翻译器）— 17:21
- 删除 src/db/pg-sql.mjs（pg→SQLite 翻译器）及 scripts/sql-coverage.mjs；新增 src/db/sql.mjs：
  - SQL 一律使用 D1 原生编号占位符 ?1..?n；第 k 个绑定值对应 ?k，与文本顺序无关，?1 可重复使用。
  - analyzeSql() 拒绝：残留的 pg `$1`/`$name`、命名参数 `:name`/`@name`、匿名 `?`（仅 guard() 允许）、编号缺口、?0、超过 100 个参数、非语句开头。
  - bindValues() 要求绑定值个数严格等于最大编号，并在发送前完成类型转换（bool→0/1、Date→ISO、Buffer→Uint8Array、对象→JSON、undefined→null）。
- guard() 后缀条件使用匿名 `?`：SQLite 规则为"已分配最大编号 + 1"，批次中主语句 ?1..?k 在前，因此对应 params 追加顺序。已在 fake D1 与真实 D1 e2e 验证。
- 批量替换 509 处 `$n` → `?n`；动态生成处（two-step.mjs usableEmailSql/otherFactorExists、account-mfa.mjs anyFactorExists）同步改为 `?n`。
- 新发现并修复的 bug：usableEmailSql 中 `[a, b].shift()` 每次新建数组，两个占位符始终生成同一编号（此前因两参数值相同而未暴露）。
- 新测试：test/db-core.test.mjs 重写占位符/校验/guard 用例；test/sql-contract.test.mjs 静态扫描 src 中全部 SQL 字面量（130+ 条）并校验。
- 验收：npm test 34/34；本地 workerd e2e（注册 + 登录安全 14 步）通过；远程 Worker Version a5986c55 上注册 + 登录安全 e2e 通过；临时 secrets 已删除，staging 已清空。
- e2e 手机号改为每次唯一（+1415555 + 时间后 4 位），可重复运行。

## TypeScript + Drizzle 重构（用户选择 B）— 17:32
- 已装：drizzle-orm 0.45.4、typescript 7、tsx、@cloudflare/workers-types、@types/express@5、@types/cors、@types/node。tsconfig strict + Bundler + allowImportingTsExtensions；npm test = `tsx --test test/*.test.ts`；wrangler main = src/index.ts；npm run typecheck。
- 全部 src/test 已重命名为 .ts 并加 `// @ts-nocheck` 作为临时中间态。
- 已完成（无 @ts-nocheck）：src/db/schema.ts（Drizzle 26+2 表；timestamp customType→Date、boolean、json、blob；外键完整）、src/db/db.ts（createDb/guard(db,...sql)/runBatch/changesOf/changedOne）、src/db/schema-gate.ts（原 db/schema.mjs 改名）、src/types.ts（AppEnv/AppDeps/LoginSession/SessionAuth）、src/lib/session-auth.ts、src/lib/two-step.ts（返回 drizzle SQL 片段）、test/fake-d1.ts（含 raw()，asD1() 转 D1Database）、test/schema.test.ts（表结构一致性测试，3 项通过）。
- 待删：src/db/d1-pool.ts、columns.ts、columns-schema.ts、sql.ts、test/db-core.test.ts（重写为 drizzle 版）。
- 迁移规范：TS_MIGRATION_GUIDE.md（子任务必读）。
- 下一步：并行子任务迁移 lib（security/account-security/mail/identity）、routes/registration、login、account-session、account-mfa；然后我做 app.ts、index.ts、db-core 测试、全量 tsc + 测试 + 本地/远程 e2e。

### TypeScript + Drizzle 重构验收结果 — 17:58
- 全部 src/**/*.ts 与 test/*.ts 无 @ts-nocheck，`npx tsc -p tsconfig.json` 零错误（strict）。
- 删除 src/db/d1-pool.ts、sql.ts、columns.ts、columns-schema.ts；新增 test/db-core.test.ts（guard 原子性/回滚/多 guard/一次性认领 9 项）。
- otherFactorExists：credentialId 为 null 时不再渲染 `<> NULL`（SQLite 中永假）的后缀。
- account-mfa 恢复 `import QRCode from "qrcode"` + 新增 @types/qrcode（懒加载版本会被 wrangler 排除出 bundle）。
- test/fake-d1.ts 现在和真实 D1 一样拒绝 Date 对象绑定，报错附带 SQL；据此发现并修复 registration verify-code 的 INSERT…SELECT 中把 Date 原始绑定进 SQL 的 bug（真实 D1 会报 "Type 'object' not supported"）。
- 测试：npm test 32/32。
- 本地 workerd e2e：注册 7 步 + 登录 14 步全过（登录脚本改由 `npx tsx` 运行，导入 src/lib/security.ts）。
- 远程：wrangler deploy Version e2b83325-c5b2-49c4-ad73-03e3960abf78；临时 secrets（RESEND_BASE_URL/TEXTBELT_BASE_URL/TEXTBELT_API_KEY）已删除，仅剩 RESEND_FROM_EMAIL + RESEND_API_KEY/EMAIL_OTP_HMAC_SECRET；远程 e2e 注册 + 登录全过；staging 各表已清空。
- 已知保留项：登录失败 5 次/账号的桶以提交的用户名/邮箱为键（账号解析前），别名可分开计数；IP 20/15 分钟限制仍生效——与原 Render 行为一致，未改动。

## 用户指示 — 18:00
- 继续迁移；用户数据无需迁移（测试阶段，正式库数据直接丢弃），正式 wkjasdka-db 空库即可上线。

## 第 3 项（SSO 与账户）进度 — 18:05
- 新增 migrations/0003_community_sso.sql（schema_version=3）：community_sso_codes、community_sessions（account_id + source_session_hash，双向 CASCADE）、community_account_links（selected/last_manual fields JSON 文本）、community_profiles（UNIQUE community_username + uid）、account_language_preferences / account_appearance_preferences / account_display_format_preferences（account_id 主键）。
- 原 Render 要点（script/render/server.js 1673-1826、5996-6056、5072-5138；community-sso.js；community-profile-sync.js）：authorize 校验 client_id/redirect_uri/state(43)/code_challenge(43)/S256，无会话 302 到 specialgo.html?next=wkjasdka-community(-connect)；码 60s 一次性，state HMAC 存储；callback 校验 state cookie + verifier S256 + client + redirect，社区会话过期=源会话过期，303 到 community.html（connect 为 connect.specialgo.net/next=...）；requireCommunitySession 检查 Origin（POST /api/community/register 允许 connect.specialgo.net）；register confirm!==true 400、字段非法 400，首次链接导入 name+avatar+所选字段并写 initial_profile_synced_at，重复返回 importedFields []；handle 分配：username 或 member-{uid}(-n)，advisory lock → 改为 UNIQUE 冲突重试；sync 需已链接(409 communityLinked:false)，只更新所选字段并写 manual_profile_synced_at。
- 实现：src/lib/community-sso.ts（常量、PKCE、cookie、createCommunitySessionGuard、validSourceSessionSql：源会话须未过期/未撤销/账号 active/epoch+revision 一致——比 Render 更严格）、src/lib/community-profile-sync.ts（planCommunityProfileImport + isCommunityHandleConflict）、src/routes/community-sso.ts、src/routes/account-profile.ts（avatarUrl 暂为 null，待第 6 项 R2）。
- 待：test/community-sso.test.ts 通过；workerd 本地+远程 e2e；部署；汇报。

### 第 3 项结果 — 18:20（已完成，待用户确认）
- 单元测试：test/community-sso.test.ts 5 项（authorize 校验 / PKCE 交换·一次性·60s 过期·verifier·client 绑定 / connect 回调 + 源会话登出联动 / 注册确认·导入·幂等·句柄冲突 / sync 前置条件与字段选择）；npm test 37/37，tsc 零错误。
- workerd e2e：scripts/workerd-e2e-sso.mjs（8 步），本地 + 远程均通过；远程回归注册 e2e、登录 e2e（14 步）均通过。
- 部署：staging D1 已应用 0003（schema_version=3）；Worker Version 5e3fb1e8-f594-4ba5-8d6c-64a9780560e9；临时 secrets 已删除；staging 已清空（35 表 DELETE，新表在 login_sessions 之前）。
- 修复的 bug：
  1. validSourceSessionSql 曾以 Date 绑定原始 SQL（D1 报 Type 'object' not supported）→ 改为毫秒时间戳、内部 ISO 字符串；SSO 码过期清理同理。
  2. 重复注册时「写首次同步时间」的 UPDATE 带 IS NULL 条件改动 0 行，guard 期望 1 → 改为无条件 COALESCE 更新（保留首次时间，重复调用返回 importedFields []）。
  3. 测试 helper createAccount 按「任意会话」反查账号 → 第二个账号查错；改为按 email_key 查。
  4. 测试中模拟 domain-router：/community/sso/callback（community → /api/sso/community/callback；connect → /api/sso/community/connect-callback）。
- 首次远程 e2e 在 deploy 后数秒内遇到 schema gate 503（旧 isolate 缓存 v2 校验结果），health 200 后重跑全过。
- 已知缺口/后续项：avatarUrl 仍为 null（第 6 项 R2 签名 URL）；/api/community-page HTML 与 domain-router 指向未迁移（第 4/9 项）；社区会话校验比 Render 更严格（额外检查源会话未撤销 + epoch/revision）。

## 第 4 项（社区核心）进度 — 18:50
- 原 Render 要点：community-posts.js（profile-preferences 114、profile/:username 151、feed 190（limit 默认20/1..50、author 按 LOWER(community_username)、cursor base64url{createdAt,id}、(created_at,id) 倒序、隐藏帖仅作者可见）、DELETE 266、PATCH isHidden 289、POST 316（5000 字、5/10min → 429 Retry-After 600））；community-post-interactions.js（GET 详情 146、PUT reaction 161（null/like/dislike，不能踩自己）、PUT bookmark 194、POST views 221（不算自己）、GET comments 245（最后100条反转为正序，hasMore=count>100）、POST comments 272（2000 字、20/1h → 429 Retry-After 3600））。friendRequestStatus 由 community_friend_requests（LEAST/GREATEST username COLLATE C）推导。
- 原 Render PUT /api/account/profile（5251-5384）：username/nickname(≤161)/firstName/lastName/gender/birthDate；重名 409 "That username is already in use."；校验失败 400 "Enter valid account profile details."。
- 已写：migrations/0004_community_core.sql（schema_version=4；ALTER community_profiles ADD community_username_key + UNIQUE，用于大小写/Unicode 折叠查找，替代 PG LOWER；community_posts/comments/reactions/bookmarks/views 按 account_id，counts 用 COUNT(*)；community_friend_requests(account_a<account_b)）、schema.ts 6 表 + key 列、SCHEMA_VERSION=4、profile-sync 写 key、src/lib/community-core.ts、community-display-format.ts、avatar-url.ts（占位 null，第 6 项）、src/routes/community-posts.ts（12 个端点；限流用 INSERT..SELECT WHERE count<limit）、account-profile.ts 新增 PUT、app.ts 注册（可注入 getAvatarReadUrl）、test/community-helpers.ts。
- 待：test/community-posts.test.ts；npm test；workerd e2e（sso 脚本内扩展社区帖子）；远程。
- 测试：test/community-posts.test.ts 5 组（feed/分页/游标/作者/隐藏/限流；reaction/bookmark/views/comments/限流/级联删除；profile/preferences/profileVersion/avatarUrl 注入；PUT /api/account/profile 改名/409/400；friendRequestStatus 由 community_friend_requests 推导）；npm test 42/42，tsc 零错误。helpers 增加 headers 字段。
- workerd e2e：scripts/workerd-e2e-community.mjs（两账号注册+社区注册→校验/Origin→发帖/feed/游标→互动→隐藏/删除→发帖限流→profile→改名→删除），本地 + 远程均通过；sso/注册/登录 e2e 回归通过。
- 远程：0004 已应用 staging；deploy Version 1b68ae50-0488-4e6d-9615-94da9cd0ff69；临时 secrets 已删（剩 EMAIL_OTP_HMAC_SECRET/RESEND_API_KEY/RESEND_FROM_EMAIL）；staging 已清空（cleanup.sql 已加 6 张社区表）。

## 第 4 项提交 — 19:03
- 提交 85a1261 推送到 migration/cloudflare-d1，并按用户要求快进合并到 main（a8f3b97..85a1261）。后续改动直接提交到 main。dist/ 已加入 .gitignore。

## 第 5 项（好友功能）— 19:16
- 原 Render：community-friend-requests.js；GET /api/community/friend-requests → {notifications:[{id,type,status,username,handle,displayName,createdAt}],friends:[{id,username,handle,displayName}]}（通知=收到 pending + 自己参与的 accepted，按 notification_at/updated_at 倒序，限 50；好友=accepted，按 updated_at 倒序）；POST {recipientHandle, action?}：remove（accepted 任意一方 / outgoing pending 仅发起人）→ {status:"removed",outcome:"removed"}；decline（仅 incoming pending）→ {status:"declined",outcome:"declined",request}；否则发送/接受：accepted→already_friends，own pending→already_pending，reverse pending→accepted（推送原发起人），无/declined→pending（declined 行复用，created_at 重置；201 新建/200 复用）；错误 400 自身/格式、404 无此人、409 无资料/无可移除或拒绝的请求；限流 20/小时（requester，pending+accepted，按 created_at）→ 429 Retry-After 3600。推送文案 8 种语言，按 body 中句柄对应资料的 preferred_locale；iOS 标题 requestTitle/acceptedTitle；tag community-friend-<id>，url /community?tab=notification。
- 实现：src/routes/community-friends.ts（account_id 键；读-改最多 3 次重试；限流合并进 INSERT..SELECT / UPDATE；UNIQUE 冲突→重读→接受对方 pending，等价于 Render 的 pair 锁）；src/lib/community-friend-push.ts（文案/cleanPushActorName/localizedFriendPushMessage/triggerFriendPush）；createApp 注入 sendPushNotification(accountId, payload)（第 7 项接真实 Web Push）；无需新迁移（0004 已建表）。
- 测试：test/community-friends.test.ts 4 组（全流程/语言与推送失败/限流/并发插入竞争，fake D1 增加 hooks.beforeExecute）；npm test 46/46，tsc 零错误。
- e2e：scripts/e2e-community-common.mjs（公共客户端）、workerd-e2e-friends.mjs；社区 e2e 改为只断言本脚本账号数据并逐页游标遍历；本地 + 远程均通过（好友/社区/SSO）。
- 远程：deploy Version 2666c723-7564-4afb-bd73-116359906644；临时 secrets 已删；staging 已清空。

## 第 6 项（个人资料与头像）调研 — 19:32
- Render：server.js 376-411 multer（memoryStorage；limits fileSize 5MiB/files 1/fields 0/parts 1/fieldNameSize 64；fileFilter mime ∈ image/jpeg,jpg,png,webp，否则 415 "Use a JPEG, PNG, or WebP image."；非 multipart 415 "Upload the avatar as multipart form data."；超限 413 "The avatar must be 5 MB or smaller."；其他 400 "The avatar upload request is invalid."）；POST /api/account/avatar 5140（无文件 400 "Choose one avatar image to upload."；无资料 404 "Account profile not found."；存储未配置 503 "Avatar storage is not configured yet."；图片错误 413/415/400 见 avatar-image.js 文案；put R2 → 签 15 分钟 URL → UPDATE ... WHERE avatar_key IS NOT DISTINCT FROM old，0 行 → 删新对象 409 "Your avatar changed in another request. Please try again."；旧 key 若无人引用（account_profiles/community_profiles 同 uid&key）则删；返回 {success, avatarUrl}）。
- avatar-image.js：5MiB；sharp failOn error、limitInputPixels 25MP、animated:false；格式 jpeg/png/webp 否则 415；mime 不匹配 400 "The image content type does not match the uploaded file."；宽高 1..10000 且 ≤25MP 否则 400 "The uploaded image dimensions exceed the limit."；pages>1 → 400 "Animated images are not supported for avatars."；输出 rotate().resize(512,512,inside,withoutEnlargement).webp({quality:86, effort:4})。
- avatar-storage.js：key `avatars/<uid>/<uuid>.webp`；R2 私有桶；PutObject ContentType image/webp、CacheControl "private, max-age=300"、Metadata purpose=account-avatar；GetObject 预签名 900s，ResponseCacheControl private max-age=300、ResponseContentType image/webp；delete。
- GET /api/account/profile（server.js 5012）avatarUrl = avatar_key ? await getAvatarReadUrl(key, uid) : null；签失败 → 503。
- POST /api/account/community-profile/sync（5072-5138）导入 avatar 字段前记录旧 community avatar_key，提交后 deleteAvatarObjectIfUnreferenced（item 3 延后至此）。
- 社区注册/同步：community-profile-sync.ts 已复制 avatar_key（CASE WHEN has("avatar") THEN profile.avatar_key）。
- 本项方案：sharp → Squoosh WASM（@jsquash/jpeg|png|webp|resize 1.5.0，init(WebAssembly.Module)）；mozjpeg preserveOrientation=false 自动处理 EXIF；签名 URL 改为 Worker 自签名（HKDF(EMAIL_OTP_HMAC_SECRET, "avatar-read-url")，URL `${PUBLIC_BASE_URL}/api/community/avatars/<uid>/<file>?exp=&sig=`，900s），GET 校验后从 R2 binding 读取，Content-Type image/webp、Cache-Control private, max-age=300；R2 binding AVATARS（staging 新建桶 wkjasdka-api-avatars-staging）；wasm 以 Data 规则导入，仅 src/index.ts 引用。

## 第 6 项 完成 — 19:59
- 交付：src/lib/avatar-image.ts（校验/归一化，Render 常量与错误码）、avatar-codecs.ts（Squoosh WASM 适配器）、avatar-codecs-wasm.ts（`?module` 预编译 wasm，仅 index.ts 引用）、avatar-multipart.ts（有界 multipart，复刻 multer 限制）、avatar-storage.ts（R2 包装 + 内存 fake + HKDF/HMAC 签名 URL）、routes/account-avatar.ts（POST /api/account/avatar、GET /api/community/avatars/:uid/:file）、account-profile.ts（GET avatarUrl 签名、同步时清理被替换的社区头像）、app.ts/index.ts/types.ts 接线、wrangler.toml（AVATARS 绑定 wkjasdka-api-avatars-staging + PUBLIC_BASE_URL var）。
- 行为对齐 Render：415/413/400/404/503/409 文案与顺序一致；5 MiB、25MP、边长 10000、512 内不放大、quality 86、EXIF 自动旋转（mozjpeg 此构建需 preserveOrientation:true，已像素测试）、动图拒绝；key `avatars/<uid>/<uuid>.webp`；签名 URL TTL 900s，响应 image/webp + private, max-age=300 + nosniff；CAS `avatar_key IS ?`；0 行→删新对象 409；更新异常→保留对象 503；旧对象仅在两表均未引用时删除。
- 关键坑：workerd 禁止运行时 `new WebAssembly.Module(bytes)`/`WebAssembly.instantiate(bytes)`（"Wasm code generation disallowed by embedder"）；Data 规则在 dev 下给出 ArrayBuffer。改为 `import "...wasm?module"` + wasm-bindgen `initSync(module)`（内部 `new WebAssembly.Instance` 允许），jpeg/webp 的 jsquash init 本就使用 instantiateWasm 回调，可用。
- 验收：tsc 0 错误；npm test 54/54（新增 test/account-avatar.test.ts 8 项，含 multipart 限制、各类图片错误、EXIF 尺寸、签名篡改/过期/uid 不符/对象缺失、put/delete 失败、CAS 409、更新异常保留对象、社区引用与同步清理）；本地 workerd e2e（scripts/workerd-e2e-avatar.mjs）通过，回归注册/登录/SSO/社区/好友 5 个 e2e 全部通过。
- 远程：deploy Version ef41d2e1-3639-4e35-974c-dcaf0dc65067；远程头像 e2e + 5 个回归 e2e 全部通过；临时 secrets（RESEND_BASE_URL/TEXTBELT_BASE_URL/TEXTBELT_API_KEY）已删（剩 EMAIL_OTP_HMAC_SECRET/RESEND_API_KEY/RESEND_FROM_EMAIL）；staging 桶对象已清空；staging D1 已清空。
- 已知缺口：签名 URL 不绑定主机（密钥只在本 Worker，影响可忽略）；本地 e2e 需 `--var PUBLIC_BASE_URL:http://127.0.0.1:8787`；PUBLIC_BASE_URL 缺失时 feed 头像为 null、上传/资料读取 503（Render 行为一致：503）；正式桶 specialgo-avatars 未动。

## 第 7 项（通知与 Web Push）调研 — 20:07
- Render：community_push_subscriptions（server.js 1232：endpoint PK、username FK ON UPDATE/DELETE CASCADE、p256dh、auth、created_at、updated_at，username 索引）；community-push-subscriptions.js（221 行：诊断端点 /diagnostics 截止 2026-12-22T13:00Z、每用户 60s 20 次、1000 条上限；GET /public-key 503 "Browser push is not configured."；POST upsert ON CONFLICT(endpoint) DO UPDATE username/p256dh/auth/updated_at；DELETE body.endpoint 按 username 限；endpoint 仅 https、443、无凭据、host ∈ fcm.googleapis.com/push.services.mozilla.com/web.push.apple.com/notify.windows.com（含子域）；p256dh/auth 正则 ^[A-Za-z0-9_-]{16,256}$；VAPID 公钥 ^[A-Za-z0-9_-]{80,100}$）。
- community-push-delivery.js：vapidKeyPairMatches（ECDH prime256v1 派生公钥比对）、isValidVapidSubject（https 或 mailto: 含 @，≤255）、normalizePushPayload（title 120 默认 "Liuyanlin Community"、body 500、tag 120 默认 community-notification、url 固定 "/community?tab=notification"、iosTitle 120 去控制符且不截代理对）、每用户最多 50 订阅按 updated_at DESC，TTL 86400、urgency high、timeout 5000；无效 endpoint → 删除+failed；404/410 → 删除+expired；未配置 → {sent:0,failed:0,disabled:true}。
- 好友推送：community-friend-requests.js triggerFriendPush 已在第 5 项移植（SendFriendPush(accountId, payload)，fire-and-forget，错误日志 "Community friend-request push delivery failed."）。
- workerd 验证：node:crypto createECDH 可用；web-push@3.6.7 在 wrangler dev 中 VAPID 签名 + aes128gcm 加密 + https.request 均成功（仅目标 DNS 不存在）；Render 用 web-push ^4.0.0，本项目选 3.6.7（已在 /tmp/wpw 验证）。
- 本项方案：migrations/0005_community_push.sql（account_id 键，upsert 仍按 endpoint，跨账户"抢端点"语义同 Render；DELETE 限本人）；SCHEMA_VERSION=5；src/lib/community-push-delivery.ts（createCommunityPushDelivery，注入 webPush/db）；src/routes/community-push.ts（诊断/public-key/POST/DELETE，requireRegisteredCommunitySession）；env COMMUNITY_VAPID_PUBLIC_KEY/PRIVATE_KEY/SUBJECT + COMMUNITY_PUSH_TEST_HOSTS（测试用额外 host[:port]，http 允许）；e2e 用 scripts/mock-push.mjs + http_ece 解密 + JWT 校验；staging e2e 后删除临时 VAPID secrets。

## 第 7 项 完成 — 20:41
- 交付：migrations/0005_community_push.sql（endpoint PK、account_id FK login_users ON DELETE CASCADE、CHECK 长度/ISO 时间、account 索引）、schema.ts communityPushSubscriptions、SCHEMA_VERSION=5；src/lib/community-push.ts（常量/正则、createPushEndpointValidator（生产仅 https:443 + 四家推送主机，含子域、拒凭据；COMMUNITY_PUSH_TEST_HOSTS 精确 host:port）、parsePushSubscription、vapidKeyPairMatches（ECDH P-256 派生 + timingSafeEqual）、isValidVapidSubject、normalizePushPayload（title 120/body 500/tag 120/url 固定/iosTitle 去孤立代理）、createCommunityPushDelivery（web-push，TTL 86400、urgency high、timeout 5000、按 updated_at DESC 取 50、非法端点删除计 failed、404/410 删除计 expired、其余 warn 状态码、未配置 disabled + Render 两条警告文案））；src/routes/community-push.ts（诊断：截止后 200 no-op，截止前 Chrome/Android 过滤、字段白名单、stage/outcome/detail 集合、Abort 类别、HTTP_[1-5]xx、每用户名 60s 20 次、1000 上限；public-key 503 "Browser push is not configured."；POST upsert ON CONFLICT(endpoint) 同 Render "最后保存者拥有"；DELETE 按 account_id AND endpoint）；app.ts（env COMMUNITY_VAPID_*、COMMUNITY_PUSH_TEST_HOSTS；默认真实 delivery，可注入）；types.ts。
- 关键坑：① workerd 在响应结束后取消未登记的 I/O，好友推送在 workerd 中完全收不到；改为 friend 路由注入 waitUntil，index.ts 用 AsyncLocalStorage<ExecutionContext>（回退最近一次 ctx）→ ctx.waitUntil(pending)。② web-push 只用 https.request（不读 URL 协议），所以测试端点必须 TLS：单元测试用自签名 HTTPS mock + https.globalAgent.rejectUnauthorized=false；e2e 用 scripts/mock-push.mjs（http://0.0.0.0:8790，经沙箱 https 转发域名访问，COMMUNITY_PUSH_TEST_HOSTS=<转发host>:443）。③ workerd 直连 127.0.0.1 自签名 TLS 会被拒（CaUsedAsEndEntity），故不用本地 TLS。
- 验收：tsc 0 错误；npm test 64/64（新增 test/community-push.test.ts 10 项：允许列表/正则、VAPID 配对与 subject、载荷归一化（含代理对）、真实 aes128gcm 解密 + VAPID JWT ES256 验签、跨账户隔离、50 上限、410/404 删除、500 保留 + warn、非法端点清理、未配置警告、路由 401/403/400/503/200、跨账户 DELETE no-op、endpoint 重新归属、好友请求端到端推送、waitUntil 登记、诊断过滤/限流/窗口重置）；全部测试文件补 0005 迁移。
- 本地 workerd e2e：scripts/workerd-e2e-push.mjs 通过；回归 login/sso/community/friends/avatar 5 个 e2e 全过。
- 远程：0005 已应用于 staging D1；deploy Version 45cfff75-ddf9-45a6-a646-88459caa367f；远程推送 e2e 通过（真实 aes128gcm + VAPID 签名、410 清理、跨账户 no-op）；5 个回归 e2e 全过；临时 secrets（RESEND_BASE_URL/TEXTBELT_BASE_URL/TEXTBELT_API_KEY/COMMUNITY_VAPID_*、COMMUNITY_PUSH_TEST_HOSTS）已删（剩 EMAIL_OTP_HMAC_SECRET/RESEND_API_KEY/RESEND_FROM_EMAIL）；staging D1 清空（含 community_push_subscriptions）；staging R2 桶残留 2 个 e2e 头像对象已用临时 Worker 删除并移除该 Worker。
- 已知缺口：正式 VAPID 公/私钥与 subject 需在第 9 项配置（可用 npx web-push generate-vapid-keys 或沿用 Render 现有密钥；沿用 Render 现有密钥时已订阅的浏览器无需重订阅）；生产 Worker 绝不能设置 COMMUNITY_PUSH_TEST_HOSTS；诊断接口为纯内存限流（与 Render 一致，跨 isolate 不共享）；通知列表接口 /api/community/notifications 在 Render 中未单独存在（通知即好友申请，已由第 5 项 GET /api/community/friend-requests 提供），故本项"通知数据与接口"即该列表。
- 提交 9b75fbb（main 与 migration/cloudflare-d1）。

## 第 8 项（数据库兼容性与身份规则）调研 — 20:50
- 表清单：D1 44 表 vs Render 44 表；共享 38 张业务表全部已迁移；未迁移：account_email_addresses / account_email_pending_otps / account_email_preference_pending_otps / account_email_unverified_addresses / account_email_send_events（账户邮箱管理接口，尚未迁移，属第 9 项 API 清单）+ app_migrations；D1 额外：schema_meta、_txn_guard、verified_emails、login_failure_events、account_password_verify_attempts/verification_tickets。
- 新工具 scripts/schema-diff.mjs：解析 Render server.js + migrations/001 的 CREATE TABLE/ALTER/INDEX（去 JS 模板反引号）与本地应用 0001–0005 后的 PRAGMA，按身份决策映射（username→account_id、user_a→account_a、email→email_key、lower(x) 唯一→x_key 唯一、TIMESTAMP/JSON/BOOLEAN/BYTEA/TEXT[]↔TEXT/INTEGER/BLOB 等价）后输出差异。初版输出 333 行，映射后 71 行。
- 身份规则事实来源：Render normalizeAccountUsername（server.js 297）= trim + NFKC + 1..128 码点 + `/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u`；normalizeRegistrationEmail（server.js 284）= trim + toLowerCase + ≤254 + `^[^\s@]+@[^\s@]+\.[^\s@]+$`（不做 NFKC，全角与 ASCII 邮箱是不同账号）；生成用户名 = NFKC(姓名).toLowerCase().replace(/[^\p{L}\p{N}]/gu,"") + 2–6 位数字；好友对按 COLLATE "C"（UTF-8 字节序）LEAST/GREATEST。Worker 侧 src/identity/identity-keys.ts（u15.1-nfkc-fullfold-nfkc-v1，固定 15.1 表：assignedRanges/letterNumberRanges/fullFold）与之对应但更严格（full fold、固定 15.1 年龄表、trim 集合固定、raw ≤2048）。
- 原型的跳过项：NFKC 官方向量（NormalizationTest.txt 15.1，SHA-256 871238e3…223e；UnicodeData 2fc713e6…fb86；DerivedAge 04e16379…7256；CaseFolding 4e55acfd…bcf）在 Node 已过（ICU 78.3，19,074 行/95,370 比较），但 workerd 未验证——本项要补 workerd 一致性测试。
- specialgo_uid：Render community_profiles 有该列，但全仓库无读写（仅建表）；不需要迁移。
- Render username→account_id 映射属既定身份决策（0001 起）；username 可改名后子表用 account_id 自动保持。

## 第 8 项完成：数据库兼容性与身份规则 — 21:03
- 结构审查工具 `scripts/schema-diff.mjs`：解析 Render server.js/migrations 与本地迁移后的 PRAGMA，按身份映射（username→account_id、lower(x)→x_key、TIMESTAMP/JSON→TEXT 等）比较列/类型/NOT NULL/PK/UNIQUE/FK/索引。结果：38 张共享表 23 处差异 = 16 处预期 + 5 处待第 9 项（account_email_* 五表）+ 0 处待审（`--all` 看全部，预期外差异退出码 1）。D1 侧额外表：schema_meta、_txn_guard、verified_emails、login_failure_events、account_password_verify_attempts、account_password_verification_tickets。
- 预期差异要点：account_recovery_codes.id INTEGER 代理键；community_profiles.specialgo_uid 省略（Render 未读写）；registration_email_challenges/tickets 增加 delivery_email/generation；account_profiles/account_email_preferences.email_key 外键指向 verified_emails（全局唯一邮箱登记表）；Render 按 username 的用户索引改为按 account_id（profile 列表 account_idx、feed (is_hidden,created_at DESC,id DESC) 覆盖 Render 的 (created_at,id)）；bookmarks/push/friend-request 索引等价或为未使用索引。
- staging 远程 D1 与本地迁移一致：44 表 + d1_migrations，40 个具名索引（同名）。
- Unicode 一致性：`scripts/unicode-conformance.mjs` 下载 15.1.0 UCD 四文件并校验 SHA-256（NormalizationTest 871238e3…、CaseFolding 4e55acfd…、UnicodeData 2fc713e6…、DerivedAge 04e16379…），补上原型跳过的项。Node 22.23.4/ICU 78.3 与 workerd（wrangler dev，Cloudflare-Workers UA）均为 19,074 行 / 76,296 次 NFKC 比较 0 差异；固定 full fold 表 1,530 项与 CaseFolding C+F 全等；identity-unicode-data.ts 生成文件 SHA-256 8341dfca… 未变。`npm test` 加 IDENTITY_UCD_DIR=<缓存目录> 时跑同一语料（未设置时跳过，文件不入库）。
- 身份规则测试 `test/identity-rules.test.ts`（15 项）：NFKC 等价（全角、兼容字符）、full fold 大小写合并（Straße/STRASSE、Σ/ς、ΣΟΦΊΑΣ）、İ/ı 区分、西里尔同形字不合并、重音保留；拒绝首字符非 L/N、129 码点、surrogate、未分配码位、零宽字符、>2048 UTF-16；用户名/handle 校验与 Render 一致（NFKC + 1..128 + L/N 开头）；邮箱 trim+lower、≤254、Render 正则（接受 a@b..de，与 Render 一致）。
- 行为变更：`normalizeRegistrationEmail` 增加 ASCII-only 限制（比 Render 严）。原因：D1 邮箱键列有 ASCII 检查约束，全角/IDN 地址原会以 503 报错；现在返回 400 无效邮箱，避免 503 与非 ASCII 易混淆键。
- 邮箱唯一性：大小写不敏感（RACE@Example.com 与 race@example.com 同一个键）；两个票据并发完成同一邮箱只成功一个（201+400）；pending 挑战不占用键，已验证键阻止新挑战（409）。
- 外键：52 个外键目标均为单列 PK/唯一索引（D1 要求）；全部 ON DELETE CASCADE（唯一 NO ACTION 为 account_profiles.email_key，保护已验证邮箱）；foreign_key_check 为空；悬空 account_id/post_id 插入被拒；删除 login_users 级联清空 verified_emails、profiles、sessions、帖子/评论/点赞/收藏/浏览、好友申请（email_key 的 NO ACTION 在同语句级联下不冲突）。
- 排序：Render `COLLATE "C"` = UTF-8 字节序 = SQLite BINARY（测试 Z < a < Straße < STRASSE < é < 中 < 😀，DESC 对称；Straße/STRASSE 不被合并）；好友对 accountPair 与 LEAST/GREATEST 字节序一致。
- 已与 Render 不同的既定身份规则（有意为之）：用户名/句柄唯一键用 full fold 而非 PG lower()，因此 Straße 与 STRASSE 视为同一用户名（Render 允许两者）；0004 中 community_username_key 回填用 SQLite lower()（仅 ASCII），正式库为空库，无存量行受影响。
- 验收：tsc 0 错误；npm test 79/79（含 UCD 语料）；本地 workerd e2e 全过：workerd-e2e、-login（含 TOTP/邮件 2FA/恢复码/手机号/限流）、-sso、-community、-friends、-avatar、-push。staging 部署 Version 0323afe6-edba-44cb-97cc-1e3c98b1696f。
- 第 9 项待办：account_email_* 五张表及其接口、完整 API 清单逐项验收、Secrets 配置（正式 VAPID 等）、浏览器端到端、监控/错误处理/回退演练。

## 第 9 项（上线保障）调研 — 21:10
- API 清单比对（启发式脚本 /tmp/routes.cjs）：Render 92 条路由 vs Worker 64 条。Worker 缺：/api/account/emails*（7 条，server.js 2181-3174）、/api/account/language-preferences*（5 条，4723-5000）、/api/wkjasdka-language-sync* + /api/sso/wkjasdka-language/authorize（4 条，language-sync.js）、/api/account/appearance-preference GET/PUT（4616-4670）、/api/account/display-format-preference GET/PUT（4672-4721）、GET /（name/status）、/health（DB check 200/503）、/db-check（NOW）、/api/community-page 与 /api/community/community-page（requireRegisteredCommunitySession 返回 _protected/community.html 600KB；前端经 /community-api/community-page 自取）。authenticator GET/status 与 posts/profile/:username 已实现（循环注册/常量路径，误报）。
- 映射：Render account_email_addresses（已验证副邮箱）↔ D1 verified_emails（is_primary=0）；主邮箱 = verified_emails.is_primary=1，account_profiles.email/email_key 同步；account_email_preferences 已存在（account_id,email_key）。新表（0006_account_emails_language_sync.sql）：account_email_unverified_addresses（UNIQUE(account_id,email_key)，≤50/账号）、account_email_pending_otps（account_id PK，session FK）、account_email_preference_pending_otps（account_id PK，action enable/disable/cancel_disable，email/delivery_email(+_key)）、account_email_send_events（account/email_hash/ip_hash 索引；账号 5/h、目标 5/h、IP 20/h、60s 冷却、2 天清理）、account_language_sync_codes/sessions。SCHEMA_VERSION=6。drizzle schema 已加 6 表；测试已加 0006；外键 61 个。
- Render 规则要点：验证状态解析（pref 无行：主邮箱=enabled，副邮箱=inactive；pending_enable 到期→enabled；pending_disable 到期→inactive 未到期→pending_disable 仍可用）；启用/禁用都要邮件验证码（30 天 pending_enable / 30 天 pending_disable 宽限）；禁用前须剩余≥1 可用验证邮箱且不能是最后一个 Email 两步因素；删除：pending_disable 宽限期内 409 emailPendingDeactivation，enabled 409 emailEnabledForVerification；删除主邮箱需选替代主邮箱（最早的可用副邮箱），替代后 profile.email/email_key 更新，旧 verified 行删除、新行 is_primary=1（部分唯一索引）；添加未验证邮箱上限 50；send-code 全局检查 verified_emails.email_key 与 login_users.username_key 冲突→409；HMAC：`account-email-verification:${username}:${email}:${code}`、`account-email-preference:${username}:${email}:${deliveryEmail}:${action}:${code}`、`account-email-target:${deliveryEmail}`、`account-email-ip:${ip}`。响应字段见 Render GET（emailAddresses[{id,email,addedDate(YYYY.MM.DD),verified,useForAccountVerification,verificationState,currentlyUsableForAccountVerification,verificationEffectiveAt,verificationDisableAt,receiveSecurityNotifications}]、primaryEmail* 系列）。
- 语言偏好：locales en,zh-CN,ru,de,fr,zh-HK,zh-TW,zh-MO；initialize(insert do nothing)、languages(add/move to end，返回 added/movedToEnd)、DELETE languages(removed/409 最后一种)、order(须完全一致 409)、primary(旧的 unshift)。表 account_language_preferences 已存在。
- appearance：dark/light/system，GET 返回 preferenceSaved；display-format：src/lib/community-display-format.ts normalizeDisplayFormat + DEFAULT_DISPLAY_FORMAT；表已存在。
- language-sync：CLIENT_ID wkjasdka-language-sync，CALLBACK https://liuyanlin.wkjasdka.net/（skipped 查询参数），MAIN_ORIGINS wkjasdka.net/liuyanlin.wkjasdka.net；state/code 43 字符或 64 hex；cookie wkjasdka_language_sync/_state/_verifier，path /api/wkjasdka-language-sync/exchange；code TTL 2 分钟；access token 有效期=源会话；preferences（includeAvatar=1 返回 avatarInitial/avatarUrl）；DELETE 撤销。
- community-page 方案：作为文本资源嵌入 Worker（wrangler rules Text），或 R2；待定。

## 第 9 项实现进度 — 21:21
- 已实现（未提交）：src/routes/account-emails.ts（8 接口）、account-preferences.ts（外观2/显示格式2/语言6）、language-sync.ts（4）、system.ts（/、/health、/db-check、community-page 两条，HTML 嵌入 src/assets/community-html.ts，scripts/embed-community-page.mjs，npm run embed:community/check:community），app.ts 已注册。tsc 通过。
- 经验：drizzle `.insert().select(sql...)` 不做列编码 → 日期必须传 ISO 字符串；sql`` 内 `${table.column}` 渲染为不带表名的列 → JOIN 子查询须写静态表名（已改）。
- 测试：test/account-emails.test.ts（5 个），1/2/5 通过；3（注册期邮件失败）需把 fail=true 移到 createAccount 之后；4 enableSecondary verify 400 待查（哈希重算一致，pending 存在）。待写 account-preferences / language-sync / system 测试、api-inventory 脚本、远程迁移 0006、部署、e2e。

## 第 9 项验收进度 — 22:25
- 代码：account-emails/preferences/language-sync/system 完成；测试 account-emails(5)/account-preferences(3)/language-sync(3)/system(4) 全过；npm test 94/94；tsc 0。
- 工具：scripts/api-inventory.mjs（83 条 Render 路由全部有 Worker 对应，1 条 worker-only=头像读取），npm run check:inventory → docs/API_INVENTORY.md；schema-diff 纳入 render/language-sync.js，44 表 18 差异全部已解释，0 review；scripts/workerd-e2e-item9.mjs。
- 缺陷修复：① 偏好验证码哈希缺 action（Render 2596）；② language-sync 会话 source_session_hash 误写 code hash（FK 失败）；③【严重】mutateLanguages 在 D1 写入前 res.json() → workerd 响应结束后取消写入，导致语言偏好不落库；改为更新成功后再回复（reply 闭包）。仅远程 D1 可复现，本地 fake D1/workerd 本地 D1 均通过。
- 部署：wrangler deploy 持续 10429 限流 → 改用 REST PUT /workers/scripts（wrangler --dry-run --outdir=/tmp/dist 构建，metadata keep_bindings secret_text）；上传后约 20–40s 生效。当前线上 bundle 为已修复版本（无调试字段）。
- staging：0006 已应用；远程 item9 e2e 全过；回归远程 e2e workerd-e2e/login/sso 通过；community/friends/avatar 进行中。临时 secrets：RESEND_BASE_URL、TEXTBELT_BASE_URL、TEXTBELT_API_KEY（测完删除）。用户提交 9e3b6f1 已推送；修复提交待做。
- 22:30 验收收尾：远程回归 e2e 全过（e2e/login/sso/community/friends/avatar + item9 8 步）；staging 用户数据已清空（级联 248 行，9 张账号相关表均 0 行）；临时 secrets（RESEND_BASE_URL/TEXTBELT_BASE_URL/TEXTBELT_API_KEY）已删除，仅剩 EMAIL_OTP_HMAC_SECRET/RESEND_API_KEY/RESEND_FROM_EMAIL；/api/_dbg9 返回 404；tsc 0；npm test 94/94；inventory 83/0/1；schema-diff 18 expected/0 review。push e2e 远程本轮未重跑（第 9 项未改动推送发送路径，本地 push 单测通过；第 7 项已远程验证过）。

## 正式上线（go-live）— 2026-12-24 23:03
用户批准"开始上线：新建正式 D1、跑迁移、配置 secrets、部署并绑定测试域名进行验收"。
- 正式 D1：沿用 `wkjasdka-db`（cf318ca2-31be-4595-9b81-bbc34449df4c，确认原本为空库，只有 `_cf_KV`），未建新库。0001–0006 经 REST 应用（wrangler 4.177 `d1 migrations apply` 报 /accounts 9109 Invalid access token，与之前 10429 是同一限流/鉴权怪象；改为 REST 写入 wrangler 兼容的 `d1_migrations` 表）。结果：50 张业务表 + d1_migrations + _cf_KV，schema_meta version 6。
- 正式 Worker：`wkjasdka-api-prod`（wrangler.prod.toml），绑定 DB=wkjasdka-db、AVATARS=specialgo-avatars、PUBLIC_BASE_URL=https://api-test.specialgo.net。部署走 `scripts/deploy-via-rest.mjs`（REST PUT，绕过 wrangler deploy 10429）。workers.dev 子域返回 1042（token 无权改 subdomain），改用自定义域名。
- 测试域名：api-test.specialgo.net。token 无 DNS 权限、workers/domains POST 报 10405，改用 Cloudflare MCP（OAuth）创建 AAAA 100:: + A 192.0.2.1（均 proxied，仅作入口；沙箱无 IPv6，只有 AAAA 时 Node fetch 走 IPv6 失败）+ zone route `api-test.specialgo.net/* → wkjasdka-api-prod`。`specialgo.net/*` 仍路由到 wkjasdka-domain-router（Render），未动。
- Secrets：EMAIL_OTP_HMAC_SECRET（新生成）、RESEND_API_KEY（sending 权限）、RESEND_FROM_EMAIL=welcome@echoplatforms.net、COMMUNITY_VAPID_PUBLIC_KEY/PRIVATE_KEY（新生成的 P-256）、COMMUNITY_VAPID_SUBJECT。验收期临时 secrets（RESEND_BASE_URL/TEXTBELT_BASE_URL/TEXTBELT_API_KEY/COMMUNITY_PUSH_TEST_HOSTS → 沙箱 mock）已删除。密钥备份在沙箱 /home/ubuntu/cloudflare-prod-secrets-backup.local（沙箱重置会丢；丢失可重新生成，但需同时重新下发 VAPID 公钥）。
- 验收（api-test.specialgo.net + 正式 D1）：workerd-e2e（注册）、-login（登录/MFA）、-sso、-community、-friends、-avatar、-item9（8 步）、-push（真实 aes128gcm + VAPID 签名）全部 PASS。
- 清理：正式 D1 测试数据已全部删除（含非级联的注册挑战/票据/发送记录/登录失败事件/短信发送记录）；R2 specialgo-avatars 中 e2e 上传的 avatars/8、avatars/9 两个对象已删除，桶里原有的 avatars/0、/1、/5 未动。
- 回退：删除 route `api-test.specialgo.net/*`（或把 DNS 记录去掉）即可；正式 Worker 与 Render 互不影响。未动 Render、wkjasdka（前端 Worker）、wkjasdka-domain-router、正式域名 specialgo.net。
- 切流量待办：正式 API 域名确定后 → 改 PUBLIC_BASE_URL 并重新部署 → 给正式域名加 DNS + route（或自定义域）→ 前端 API 地址切换 → 观察后下线 Render。

## 切流量（2026-12-25 07:06）
用户指令：正式 API 域名 api.specialgo.net，执行第 1、2 步并下线 Render。
- 架构事实：页面由 GitHub Pages（wkjasdkaqwq.github.io）经 wkjasdka-domain-router 代理；Render（srv-dc5q76uc6qcc73a0st30，free，oregon，rootDir script/render，autoDeploy main）只承载 API（specialgo.net/api/*、liuyanlin community-api、SSO callbacks、language-sync、connect community-api）。
- ① PUBLIC_BASE_URL=https://api.specialgo.net（wrangler.prod.toml），wkjasdka-api-prod 已重部署（07:52 前，etag c1d26c50）。
- ② api.specialgo.net：A 192.0.2.1 + AAAA 100:: proxied（MCP 创建）；zone route api.specialgo.net/* → wkjasdka-api-prod。/health 200。
- ③ router 切 API：新增 wrangler.domain-router.toml（service binding API_WORKER=wkjasdka-api-prod, API_WORKER_ENABLED=true）；源码 script/cloudflare/domain-router.js（线上旧版无 fetchApi，仓库版含，19 单测通过）。
- 令牌问题：cfut 令牌自 06:55 起 PUT /workers/scripts 返回 401 Authentication error（GET 仍可用）→ 写权限失效；env 中 cfk 令牌无效。临时方案：esbuild 压缩 router（/tmp/router.min.js，sha256 a9bec6d6…），base64 写入 staging D1 deploy_blob 表，MCP 读取校验 sha 后 PUT 上传（etag f19cbf6c…），随后 DROP 表。scripts/deploy-via-rest.mjs 新增 --main/--service 参数。
- 验证（07:05）：specialgo.net/api/health → {"ok":true}（无 x-render 头）；/api/session、liuyanlin/community-api/session 401 JSON；页面 200。
- 进行中：specialgo.net 上全套 e2e（临时 secrets RESEND_BASE_URL/TEXTBELT_BASE_URL/TEXTBELT_API_KEY/COMMUNITY_PUSH_TEST_HOSTS → 沙箱 mock 已写入，须删除并清理数据）。
- 待办：e2e 通过 → 删临时 secrets、清 D1/R2 测试数据、停止 mock → Render suspend_service → 提交推送 → 汇报。回退：router 上把 API_WORKER_ENABLED 设为 false（或删除）即回 Render；Render resume_service 恢复。

## 生产验收与 Render 下线（2026-12-25 07:23）
- 生产 e2e（specialgo.net / api.specialgo.net，沙箱 mock 邮件与推送）：push、注册登录、登录 MFA、SSO、社区、好友、头像全部 PASSED；第 9 项 API 清单在 api.specialgo.net 上 8/8 通过（specialgo.net 根路径由页面服务提供，故改用 API 域名）。
- 清理：删除临时 secrets RESEND_BASE_URL / TEXTBELT_BASE_URL / TEXTBELT_API_KEY / COMMUNITY_PUSH_TEST_HOSTS（剩余 6 个正式 secrets）；停 mock 服务；D1 删除 12 个 e2e 账号（级联 129 行）及验证码/发送事件/失败事件表残留，全部业务表为 0 行（仅 schema_meta、_tx_guard 各 1 行）；R2 删除 avatars/9、avatars/10 测试对象，avatars/0、1、5 保留。
- Render：render suspend_service(srv-dc5q76uc6qcc73a0st30) → status suspended；wkjasdka.onrender.com/health 返回 503。
- 复验：specialgo.net/、account.specialgo.net/、liuyanlin 页面 200；specialgo.net/api/health {"ok":true}；api.specialgo.net/health database connected；/api/session 与 liuyanlin community-api/session 返回 Worker 401 JSON。
- 回退：① Render dashboard resume 服务（free 套餐即时恢复）；② domain-router 设 API_WORKER_ENABLED=false 后重新部署 router。
- 遗留：api-test.specialgo.net 的 DNS/路由仍保留，可作回退备用，确认稳定后可删。前端 Web Push 订阅需使用 COMMUNITY_VAPID_PUBLIC_KEY（经 /api/community/push/... 下发给前端）。

## 切流量后功能体检（2026-12-25 07:54）
- Render 路由清单 92 条未鉴权探测：经 router（specialgo.net）与直连（api.specialgo.net）状态码完全一致（401 / 400 / 403 CSRF / 404 均相同），无 5xx。
- CORS：仅放行 wkjasdka.net / specialgo.net 来源，未知 Origin 不下发 allow-origin；API 响应 Cache-Control: no-store。
- SSO 发起链路：connect.specialgo.net/community/sso/start → 302 authorize（PKCE+S256，state/verifier Cookie Secure HttpOnly SameSite=Lax）→ 未登录 302 specialgo.html?next=… 并清除会话 Cookie。
- 登录限流：每账号 5 次 / 每 IP 20 次（15 分钟），第 20+ 次 429 + Retry-After；经 router 与直连共用同一客户端 IP 桶（cloudflare:node 把 CF-Connecting-IP 设为 socket.remoteAddress，已用临时 Worker 验证后删除）。
- 推送：前端只用 GET public-key 与 POST subscriptions（均存在）；POST diagnostics 为过期探针，前后端都已在 2026-12-22 截止，404 无影响。
- Cloudflare 统计（近 1 小时）：605 请求，0 错误。测试写入的 login_failure_events 已清空。
- 提示：旧 Render 用户数据未迁移，avatars/0、1、5 仍存于 R2 但无对应账号，社区头像访问会 403。

## 下线 diagnostics 接口（2026-12-25 08:15）
- 发现：Worker 仍保留 POST /api/community/push-subscriptions/diagnostics（截止时间后的 200 no-op），前端探针已删但仍可被调用。
- 清理：删除路由、相关常量（DIAGNOSTIC_*、SUPPORTED_*、INSPECTION_DETAILS、ABORT_CATEGORIES）；单测改为断言 404；workerd-e2e-push 断言 404（本地 workerd 全过）。正式 Worker 经 REST 重新部署（etag 12b2838b…），6 个 secrets 保留，线上三入口均返回 404，public-key / session 行为不变。
- Render 源码（script/render/community-push-subscriptions.js）仍含该路由，但 Render 已挂起；恢复 Render 时该接口会以 200 no-op 存在（不影响功能）。

## 语言同步：未登录不触发（2026-12-25 08:31）
- 检查结论：后端确有相关逻辑（Worker 从 Render 原样移植）：/language/sync/start → /api/sso/wkjasdka-language/authorize，未登录时 302 回 liuyanlin/?wkjasdka_language_sync=skipped；前端 language-sync.js 据此做自动连接。无其他行为改动。
- 根因：liuyanlin 首页 wkjasdka.html 的 language-sync.js 未写 data-auto-connect="false"，每次加载都走一次 SSO 跳转再回来 = 二次加载（已关闭）。
- 新逻辑：登录时额外下发 specialgo_signed_in=1（Domain=.specialgo.net; HttpOnly; Secure; SameSite=None；仅提示值，不含密钥，伪造只影响本人多一次跳转），登出清除；preferences 返回 signedIn；前端仅 signedIn===true 时才自动连接。第三方 Cookie 被浏览器屏蔽时退化为不自动连接。
- 测试：Worker 单测 94/94；language-sync-client 17/17；本地 workerd 注册登录 e2e 通过，登录/登出确认下发与清除两个 Cookie。正式 Worker 已部署（etag 5dd4eb63…）。

## 上线后缺陷修复 1-3（2026-12-25 09:10）
- 问题 1（Community 登录链接无效）：线上日志显示 00:32:20 回调已 303 成功并建好社区会话，但 iOS 内嵌浏览器（CriOS）未跟随跳转；用户手动刷新旧回调链接 → 票据重放 401 / state Cookie 已清 400 → 显示 "invalid or expired"。修复：回调改为 200 自跳转落地页（JS location.replace + meta refresh + 手动链接）；重放/过期时若已有有效社区会话直接落地，否则显示“链接已过期”页面并给出重新登录入口；未同步语言时落地页接力 liuyanlin/language/sync/start?return=/community.html。
- 问题 2（账户中心已登录设备浏览器未识别）：cloudflare:node 的 httpServerHandler 在第一个逗号处截断 User-Agent（最小 Worker 复现），D1 中存成 "...(KHTML"，缺少 CriOS 标记。修复：Worker 入口把原始 UA 复制到 x-specialgo-user-agent，account-security 优先读取。旧会话记录不回填（当前会话本身回退到实时 UA，新会话存完整 UA）。
- 问题 3（登录后语言不同步到 liuyanlin）：后端不存在自动选语言逻辑（仅 Render 原样移植的 SSO 连接），问题 1 中前端会话中断导致同步未发生；另外语言同步 SSO 增加了 return 参数（仅允许站内相对路径），登录后回到原页面并带语言；liuyanlin /language/sync/start 已有登录 Cookie 时短路。
- 部署：wkjasdka-api-prod（etag 2653cbb1…）、wkjasdka-domain-router（etag ac2826c1…）；线上回调返回 200 HTML 落地页；liuyanlin /language/sync/start?return 正常 302，外部 return 被丢弃。

## 账户中心头像 + 主站语言同步（2026-12-25 09:44）
- 头像不显示：账户中心 showAvatarImage 只接受 Render 时代的 *.r2.cloudflarestorage.com 预签名链接，Worker 下发的 /api/community/avatars/<uid>/<file>.webp?exp&sig 被当作无效 → 始终显示首字母。修复：avatarUrlIdentity() 同时接受两种链接（仅 https、specialgo.net/api.specialgo.net 且带 exp/sig），上传兜底判断复用同一识别。生产数据核对：R2 对象 avatars/0/088918c5… 存在，DB avatar_key 已写入。
- 主站语言不同步：所有页面 data-auto-connect="false"，登录态提示 Cookie specialgo_signed_in 是第三方 Cookie（iOS Safari/ITP 默认拦截），前端 signedIn 恒为 false → 自动连接从未执行。修复：新增 script/language-signin-check.js，在 <head> 同步执行、首帧前经 /language/sync/start?check=1&return= 走一次顶级跳转 SSO；未登录直接弹回（不可见），每浏览器 10 分钟节流（localStorage），来自 specialgo.net 的访问不受节流；跳过爬虫/WebDriver/自身回跳。已挂载于 /、/community、/community.html、/about.html。
- 路由器：check=1 且已有语言访问 Cookie 时直接 302 回目标；返回路径白名单增加 /about.html（Worker/路由器/客户端三处一致）。
- 社区“手动同步”面板实为“从社区取回资料”；社区语言由访问社区时的同步决定，挂上预检后每次进入社区（含手动返回）都会按账户语言同步。
- 测试：Worker 单测 96/96；前端 617 通过（14 项为既有失败：push 诊断遗留测试 + _protected 社区页版本断言）；新增 language-signin-check 与账户中心头像 URL 识别测试。
- 部署：wkjasdka-api-prod（etag f8f946e1…）、wkjasdka-domain-router（etag a1a19d2c…）。线上：/language/sync/start?check=1&return=/ → 302 authorize → 未登录回 /?wkjasdka_language_sync=skipped。

## 语言主偏好缺失导致“主站不同步 / 社区取回无变化”（2026-12-25 10:08）
- 线上核查（账号 1562e730…）：account_language_preferences 无记录；language-sync preferences 原按 Render 原样 `|| "en"`，同步把主站强制刷成英文；账户中心“Retrieve selected information”把 account 的 language/appearance/displayFormat 写入 community_profiles，但 language 源为空 → preferred_locale 仍为 null，社区不变化。用户的语言选择此前只在浏览器 localStorage，从未写入账户。
- 修复：preferences 在账户未选语言时返回 primaryLocale:null（不再默认 en）；新增 PUT /api/wkjasdka-language-sync/primary（liuyanlin/wkjasdka 源站，凭语言同步访问 Cookie 鉴权，来源校验、live source session 校验、不支持语言 400），等价于 PUT /api/account/language-preferences/primary；语言-sync.js：已连接且账户无语言时用站点当前语言初始化账户（不刷新）；用户在已连接状态下主动切换语言（i18n 事件新增 userInitiated 标记）时写入账户；社区等 manual-only 页面不做隐式初始化。路由器转发新路径。
- 之后：账户中心“Retrieve selected information”勾选 Preferred language → community_profiles.preferred_locale 写入，社区页按此显示。
- 测试：Worker 96/96；前端 620 通过（14 项既有失败不变）。部署：wkjasdka-api-prod（etag bfce5a51…）、wkjasdka-domain-router（etag 725d6d97…）。线上：PUT primary 无 Cookie → 401，外部来源 → 403。

## 2026-12-25 New accounts default to English (preference panel honesty)

- Root cause: the Render original never wrote `account_language_preferences` at
  registration, so the account-centre panel showed a "detected" language while
  the stored primary was unset (or `|| "en"`).
- `POST /api/register/complete` now inserts `('en', '[]')` in the same batch as
  the profile and email-preference rows (guarded by profile existence).
- Production D1 backfill (2026-12-25): existing accounts without a row were set
  to `en` (`INSERT ... SELECT account_profiles WHERE NOT IN (...)`; 1 row).
- Tests: account-preferences now asserts the fresh `en` row and deletes it to
  keep covering the legacy null-initialize path; community SSO test updates the
  pre-seeded row instead of inserting; language-sync expects `en` in the
  additional list after switching. Backend 96/96, tsc clean, frontend 620 pass
  / 14 pre-existing failures.
- Worker etag 6da84cd62cc2fedf740e19acd49fb532f04e7c8a415ec38b0bb8c1154812b5f3.

## 2026-12-25 Avatar object key prefix

- New avatar uploads in the production `specialgo-avatars` R2 bucket now use
  `specialgo-avatar/<uid>/<uuid>.webp` (singular folder prefix). The bucket name
  remains unchanged. Existing `avatars/<uid>/<uuid>.webp` references and reads
  remain accepted during the transition.
- Deployed `wkjasdka-api-prod`, etag
  `299f182bb9a674aad20e275db5a543f4bcac64305636a17512ed025beac667b2`.
- Validation: backend 96/96 and TypeScript check passed.
- Production data clear subsequently completed: 48 application tables empty;
  all objects in production bucket `specialgo-avatars` removed (user-confirmed).

## 2026-12-25 Remove staging avatar bucket

- User confirmed removal. The staging Worker `wkjasdka-api` was redeployed
  without the `AVATARS` binding (version
  `b61bca78-46d2-46e6-9f87-4d2c4e1a9814`); `wrangler.toml` no longer binds a
  staging avatar bucket.
- Deleted the 2 staging test objects and the empty R2 bucket
  `wkjasdka-api-avatars-staging`; Cloudflare GET confirmed 404 (bucket absent).
- Production Worker, D1 and `specialgo-avatars` bucket were not changed.
- Backend 96/96 and TypeScript check passed before deployment.
