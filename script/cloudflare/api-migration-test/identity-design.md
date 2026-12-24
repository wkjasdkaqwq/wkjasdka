# 身份规范化：本地方案与停止点

## 状态和结论

**不投产，不在任何 D1 上执行 `identity-rehearsal.sql`。** `0001_initial.sql` 已应用且已记账，不得修改或重跑当作升级；`0002_security_rate_limit.sql` 同样保留原样。本目录 SQL 是**本地、空库、仅用户名和 Community handle 的重建实验，不是迁移**；它故意没有改邮箱，也没有接入 Worker。为了避免 Wrangler 自动发现半完成迁移，当前没有创建 `migrations/0003...sql`。邮箱唯一性、可靠投递、各业务路径、不可变关联键、版本及 D1 原子性验证尚未解决，不能把局部实验说成可投产方案。旧数据允许丢弃不意味着可以不检查现存库就 `DROP`。

## 已审读的现状

- `script/render/server.js:297-302` 的资料修改用户名：`trim().normalize('NFKC')` 后按 Unicode 码点计数 1–128，首字符 L/N，后续 L/N 或 `._-`。自动注册的用户名来自 NFKC 后 JS lowercase 的姓名与随机数字。bootstrap 的 username 只 trim，可能不符合这个规则。`login_users` 的 PostgreSQL 唯一索引用 `LOWER(username)`（约 645–659）；实际登录（5386 起）只 trim，按 UTF-16 长度限 128，然后用 PostgreSQL `LOWER` 匹配用户名或**主邮箱**，优先用户名，并未在登录前 NFKC。它不以 secondary email 做该查询。PostgreSQL 的 lower/排序取决于实际数据库 locale/collation；JS lower 和 localeLowerCase 不能假定等同于它，更不能与 SQLite ASCII lower 混用。
- `community-profile-sync.js` 新建 handle 首选当前用户的原 username，冲突则依 UID 尝试 `member-{uid}`、`member-{uid}-2` 等；既有 handle 独立保留。源 `community-posts.js` 的 author 和 `community-friend-requests.js` 做 NFKC 校验，而 profile 详情路径只 trim 后校验；其查询皆 PostgreSQL `LOWER(community_username)`。现有 `ported/community-posts.mjs` 仍故意限制 ASCII、调用 SQLite lower，并不是本原型的消费者。
- 邮箱 `normalizeRegistrationEmail`（283 起）只 trim、JS `toLowerCase()`、UTF-16 长度不超过 254、简单正则 `^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$`；它并没有定义可靠的 RFC 地址解析或规范化。`account_profiles` 主邮箱和 `account_email_addresses` secondary 各有独立的 PostgreSQL lower 唯一索引，注册/添加验证会查询两表与 login_users；这些跨表检查不能被各表独立索引替代。`account_email_preferences`、`account_email_unverified_addresses` 各按用户和 lower(email) 去重；后者不同用户可重复，不能占用全局 verified key。注册挑战/票据和限流记录按规范化邮箱使用等值或 HMAC。邮箱更换、验证码、发送和恢复均须同步修改。
- 改名（5250 起）是新建登录用户、手工转移**部分**相关行、删除旧用户；源码没有转移 `community_posts` 等所有子表，旧行删除可能级联删除这些行。不要当作完整迁移算法复制，也不要擅自声称保留或删除这些数据就是目标行为。部分外键 `ON UPDATE CASCADE`，另一些为 `NO ACTION`；社区好友按 UTF-8 字节给账号对排序。恢复码和多个验证码 HMAC 包含 username 或邮箱，直接更名也影响校验/失效。
- 前端 `script/community-home-feed-footer.js:2128-2139,3617-3630` 以 NFKC + `toLocaleLowerCase()` 比较和过滤个人页作者。候选 full fold 会把 `Straße`/`STRASSE`、`Σ`/`ς` 分别合并，而这些前端比较未必相等；服务端返回的结果可能被旧前端静默过滤。必须审计和同步前端身份比较、缓存及好友状态，或明确实施经验证的兼容策略；授权始终使用服务端稳定身份，不能信任前端字符串。该文件还有基于名字的硬编码徽章，空库用户可能抢注；应改成由服务端基于稳定账号 ID 授权，或先冻结保留名规则。
- 注册和账户邮箱前端使用 `type=email`/`checkValidity()` 并在发送前转小写（`specialgo-register.html:1310-1314,1453-1475`；`specialgo-accountcentre.html:2222-2224,3329-3346`）。后端拿不到用户输入的 local-part 原大小写，浏览器邮箱输入能力也可能限制 EAI；若要原样保留或支持国际化邮箱，需要同步更改并做浏览器/真实投递验证，不能假称已保留原始输入。

## 账号名与 handle：候选 v1

`identity-keys.mjs` 提供 Worker 可用的纯 JS 原型：固定 ECMAScript trim 字符集合，原始输入限制 2048 UTF-16 code units 防 DoS，拒绝 surrogate 和 Unicode 15.1 未分配码位；`display = NFKC(trimmed)`，验证结果属于固定的 Unicode 15.1 General_Category L/N 和允许的 `._-`，最多 128 Unicode 码点；`key = NFKC(FullCaseFold_15.1(display))`，使用官方 CaseFolding C/F（默认非 Turkic），而非 JS `toLowerCase()`、`toLocaleLowerCase()`、PostgreSQL `LOWER()` 或 SQLite `lower()`。这是明确定义的组合，**不是**标准的 `NFKC_Casefold`（后者还有 default-ignorable 处理）。不把 key 再当作可显示输入验证；例如 `İ` 的 key 含 combining dot。

| 输入 | 结果/说明 |
| --- | --- |
| `中文用户`、`中文社区` | 接受且可显示和查找 |
| `Ａlice` / `alice`、`e◌́` / `É` | NFKC / 规范等价，key 相同 |
| `Straße` / `STRASSE`、`Σ` / `ς` | full fold 合并；可能比原 PostgreSQL lower 更严格 |
| `I` / `ı`，`I` / `İ` | 非 Turkic 默认规则下分别不同；后者变成 `i` + 点 |
| `paypal` / `pаypal` | 第二个含西里尔 a，key 不同；本方案**不解决**同形异码冒充 |

该规则是产品行为变化，不是原服务 lower 的逐字等价：大小写折叠会扩大冲突域，登录现在也会 NFKC；源更新的 code-point 长度和源登录的 UTF-16 长度本身不同；15.1 以后新增字符会被本候选拒绝，源运行时 Unicode 更新后可能接受；raw 2048 上限也是新增限制。旧用户数据不导入，所以不存在强制历史自动合并；仍须对新注册/改名碰撞返回 409 等可理解的结果，禁止自动更换他人名字、禁止将碰撞视为同一账号。handle 分配必须用唯一索引最终仲裁，冲突后重新挑选 member 后缀、限次，不能先查后写无约束。不要将用户名/handle 冲突与不同用户自动关联。

候选索引为 `login_users(username_key COLLATE BINARY) UNIQUE`、`community_profiles(community_username_key COLLATE BINARY) UNIQUE`，列 `NOT NULL` 且非空、无 NUL；原显示字段仍为 FK 和界面展示值。查询先在 Worker 得 key，SQL 仅 `WHERE username_key = ?` 或 `community_username_key = ?`；拿到记录后，关联表只使用数据库返回的**精确存储** parent key，不能用用户输入的不同大小写/规范等价串当 FK。保存和更新必须同一原子写同时带 display + key；数据库约束只有 key 唯一，不知道 key 是否由 display 算出。并发时处理唯一约束失败，不能单靠预查。

安全上应对双向控制字符、不可见符、混合脚本及 confusable 做独立的滥用策略/提示与审查（以 [UTS #39](https://www.unicode.org/reports/tr39/) 为参考），不要假称正规化消除了冒充或直接用 skeleton 自动合并账户。现行 L/N 白名单本已拒绝多数格式控制及不可见标记；它并不能识别所有混合脚本和同形字符。

### 实际版本保证与不可绕过条件

版本字符串 `u15.1-nfkc-fullfold-nfkc-v1` 固定了年龄、类别、折叠表和业务流程。15.1 UCD data 来源和 SHA-256：

- [UnicodeData.txt](https://www.unicode.org/Public/15.1.0/ucd/UnicodeData.txt): `2fc713e6a31a87c4850a37fe2caffa4218180fadb5de86b43a143ddb4581fb86`
- [DerivedAge.txt](https://www.unicode.org/Public/15.1.0/ucd/DerivedAge.txt): `04e16379344bdb9973cdb6f6bf0a5dd66f7cd41b014cd9f79d848768ae757256`
- [CaseFolding.txt](https://www.unicode.org/Public/15.1.0/ucd/CaseFolding.txt): `4e55acfdc32825a22e87670e9056a3bf94ad7c5400065778e9e10f8314372bcf`
- [NormalizationTest.txt](https://www.unicode.org/Public/15.1.0/ucd/NormalizationTest.txt): `871238e37e3be0696ec2bd0891119a041b052da1a84485eda05a5438724b223e`

许可见 `identity-UNICODE-LICENSE.txt`。`identity-generate-unicode.py` 校验源哈希并生成数据，输出 SHA-256 `8341dfca39ca62acf582c8a5377983bfbb1e57e2649c30e62c2752b4dffb9f4c`。**JS `normalize()` 依赖宿主 ICU，不由此文件钉死**；15.1 对已分配字符有 [UAX #15 稳定性](https://www.unicode.org/reports/tr15/#Versioning)保证，但旧版本宿主或错误实现并不能靠年龄表修复。Node 本次通过官方完整 NFKC 向量不代表 Worker 已验证。生产应选择并锁定已审计的 15.1 正规化实现/数据，或对真实 Worker 运行完整一致性测试和持续漂移监控并在不一致时禁写；不可依赖少量 sentinel 或兼容日期假设锁定 ICU。

未来版本需要数据库单例 contract/version，所有读写部署启动检查并 fail closed，禁止多个不兼容算法同时写同库；唯一索引不应把版本当作复合前缀，否则两个版本的碰撞可同时写入。仅在启动时检查不足以挡住升级前已运行的旧实例，写入应在原子语句内核验契约版本，并协调停止旧写入。升级需停写或严格双写/双读的受审协议，提前全量重算、枚举冲突并人工解决、重新建唯一索引、验证所有消费者及原子切换，再禁用旧部署；不要对已有 key 原地静默重算。可信写入通道必须受权限隔离；直接 SQL 能提供伪造且不同的 key，唯一索引无法检测显示值/key 不一致。后续要定期用**相同版本算法**全表复核并隔离异常，禁止不受控 SQL 写；不能声称 D1 有自定义 UDF/触发器能自动验证 JS 算法。

## 邮箱方案（未实现，需产品和安全确认）

用户名算法不能直接套用邮箱投递地址。[RFC 5321](https://www.rfc-editor.org/rfc/rfc5321) 保留 local-part 大小写敏感性，[RFC 6531](https://www.rfc-editor.org/rfc/rfc6531) 的 Unicode local-part 要依赖实际链路 SMTPUTF8；仅 Unicode 域名可转换为合法 IDNA A-label。**当前是否支持 EAI/SMTPUTF8 的发送服务未经验证。** 不能默默向规范化/折叠后的另一个地址发送验证码。

供审议的明确候选：将用户验证通过的可投递地址作为 `delivery_email` 原样保存；域名用**固定版本** UTS #46 nontransitional ToASCII（严格错误、Bidi、Joiner、DNS 长度选项）；local-part 另采用 `NFC(FullCaseFold_15.1(NFC(local)))` 仅形成不区分大小写的查找/预留键，连接 ASCII `@` 与已规范化 A-label 域名。须锁定精确定义的邮箱语法、IDNA 版本及选项、大小和拒绝规则，并实现和用完整数据测试；此处不是可调用的 email 实现。该策略**明确改变**源 JS lower：如 `ß` 与 `ss` 会冲突，部分有效的区分大小写邮箱也会被合并或拒绝注册；不得未经产品/安全批准采用。也可选 local-part 保持精确字节，但会改变当前不区分大小写的行为。新旧数据可丢弃并不消除这些产品/安全问题。

发生键碰撞时拒绝第二个验证账号；不同拼写命中现有账号时，仅向该账号**已保存且已验证**的真实 delivery 地址发送恢复/登录消息，绝不能按攻击者提交的相似拼写发送 OTP 并让该 OTP 授权已存在账号。新地址的所有权仅由对该精确投递目标的验证码证明，挑战和票据绑定精确目标、账户、用途、版本与原子状态。对未知/不支持 SMTPUTF8 的通路应明确 fail closed，并完成支持性验证，不要把全体 Unicode 邮箱一刀切为 ASCII 或假设发送服务已支持。

跨表唯一的可执行目标是把**所有已验证主/次地址**收敛到同一张 `verified_emails` 注册表，例如 `email_key TEXT COLLATE BINARY PRIMARY KEY`、稳定 `account_id`、`delivery_email`、`is_primary` 和每用户最多一个 primary 的 partial unique index；登录延续源行为只按 primary 邮箱匹配。主邮箱资料应引用/查询此表而不是独立维护一个互不知晓的唯一键，主次切换在一个经验证的原子批次完成并保持至少一个可用验证方式。若保留旧的两张真值表，必须设计覆盖 INSERT、UPDATE、DELETE、切换顺序、并发与回滚的注册表/触发器及 FK；各表独立 UNIQUE 不能保证全局唯一。验证中地址仍按 `(account_id, email_key)` 唯一但不占全局 verified key；preferences、OTP、验证码、发送/节流、注册挑战、票据按各自语义一致使用对应键及域隔离 HMAC，不可把 pending 持有者错误地当成 verified 所有者。其 SQL 精确模式和升级步骤必须与所有写入路径一同审查，尚未完成。

`identity-email-model.test.mjs` 用真实 SQLite 证明现有 `0001` 两张邮箱表可以跨表插入同一键，并以独立简化注册表演示不同主/次角色的冲突和 pending 作用域。该模型只保证至多一个 primary，不能保证至少一个；也不实现 email key、验证/投递、D1 并发、全部关联或改名，因此不是迁移实现。

## 本地重建演练及之后的实施顺序

1. `identity-rehearsal.sql` 被测试调用方包在单个本地 SQLite 事务中；先检查基线 46 张业务表和 `0002` 表都无行（不含 D1 迁移记账），然后重建空 `login_users` 和 `community_profiles` 并重建两唯一索引。文件不存在数据迁移且**不会验证未知表/新增触发器或 schema 指纹**；它不是完整 D1 migration。守卫捕获已知表的数据，不能替代部署停写、完整 schema 清点和受控回滚。
2. D1 默认强制 FK、每次查询/迁移在隐式事务中；`PRAGMA foreign_keys=OFF` 不能在此关闭。`PRAGMA defer_foreign_keys=ON` 只延期校验，**不会关闭 `ON DELETE CASCADE`**；绝不能通过延期来保护重建父表时的子行。见 [Cloudflare 外键文档](https://developers.cloudflare.com/d1/sql-api/foreign-keys/) 和 [迁移文档](https://developers.cloudflare.com/d1/reference/migrations/)。在 SQLite 验证迁移失败 rollback 和外键/触发器不等于证明 Wrangler/D1 的完整迁移与记账、并发控制、注入故障行为；后续仍需专门隔离环境测试并重新授权。
3. 给每个账号引入**不可变、不可复用** `account_id` 并把所有子表关系改为它，是较稳妥方向；当前 `account_profiles.uid` 源代码会复用，不能自动视为不可复用账号主键。若保留以 username 为 FK，必须枚举每个子表、HMAC/挑战、NO ACTION 和 CASCADE、好友对重排序、权限和中途失败，设计 D1 支持的完整原子改名，而不是仅更新父表或者照抄源代码。应对更名时会话、恢复码、OTP、帖子/互动/友情的保留或失效语义逐项决策和测试。
4. 所有名、handle、邮箱的创建、查找、改名、注册、验证、限流、恢复、profile/author/friend 查询等同时迁移；`ported/community-posts.mjs` 的 ASCII fallback 和 lower 必须同步替换。对 version mismatch、异常键、并发唯一冲突、各路径 400/404/409/503 做端到端测试。产品/安全审查完成后才设计新序号迁移：先停全部写入、核对 D1 历史记账和完整 schema/索引/触发器、核对所有业务表空，包含独立事件/挑战；保留回滚依据。**有任何数据或不明 schema 即停**，不要在此方案下重建或删除；必要时另建全新空库，另行授权。
5. 在隔离 D1 用 Wrangler 实际验证新迁移的原子失败/记账/FK/触发器/索引与读写并发，先验证所有业务与安全路径、EAI 邮件投递和规范化版本；之后才讨论部署与路由。此任务未修改、查询或部署任何云资源。

## 本地验证

```sh
node --no-warnings --test script/cloudflare/api-migration-test/identity.test.mjs
# 完整本地隔离套件
node --no-warnings --test script/cloudflare/api-migration-test/*.test.mjs
# 获取上述 4 个官方文件至 /tmp/ucd15；可选完整规范化向量
IDENTITY_UCD_DIR=/tmp/ucd15 node --no-warnings --test script/cloudflare/api-migration-test/identity-conformance.test.mjs
python3 script/cloudflare/api-migration-test/identity-generate-unicode.py /tmp/ucd15 /tmp/identity-unicode-data.mjs
cmp /tmp/identity-unicode-data.mjs script/cloudflare/api-migration-test/identity-unicode-data.mjs
```

本机 Node 22.23.4 / ICU 78.3 / Unicode 17.0 通过官方 15.1 的 19,074 个 NFKC 测试行（95,370 次比较）；数据表可按哈希再生成。SQLite 测试覆盖已记账的空 0001/0002、外键/触发器/记录保留、非空拒绝、注入失败 rollback、延期仍会级联、重复和并发用户名/handle 碰撞、FK 精确存储值、直接 SQL 能伪造 key，及邮箱关系模型。它们不是 Worker、Wrangler 或远端 D1 集成证明。
