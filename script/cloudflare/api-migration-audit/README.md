# Render → Workers 路由迁移审计

离线静态扫描指定的六个非测试源码文件，列出每次 `app.get/post/put/patch/delete` 注册的 HTTP 方法、路径、源码文件和 1 基行号，并可对照 Worker 团队人工维护的**已实现路由** manifest。工具不会执行 Render 源码或 Worker，不连接网络、不读取环境变量、配置文件或 secrets；比较时只额外读取调用者明确指定的 manifest 文件。Node.js 20.9+ 即可，无需安装依赖或联网。内置 Acorn 8.19.0 及其 MIT 许可证位于 `vendor/`。

从仓库根目录运行：

```sh
# 测试（不修改 Render 或 Worker；测试临时文件写入本目录并清理）
node --test script/cloudflare/api-migration-audit/audit.test.cjs

# 更新实际生产源码扫描快照；自动读取当前文件，而不是固定结果
node script/cloudflare/api-migration-audit/audit.cjs inventory \
  > script/cloudflare/api-migration-audit/inventory.json

# 与人工维护、真实声明“已实现”的 Worker manifest 对比
node script/cloudflare/api-migration-audit/audit.cjs compare --manifest path/to/worker-routes.json

# 示例：空 manifest 必然报告当前清单所有路由未覆盖；仅示范，不代表真实 Worker 状态
node script/cloudflare/api-migration-audit/audit.cjs compare \
  --manifest script/cloudflare/api-migration-audit/worker-manifest.example.json
```

两个命令均输出 JSON，路径与源码行号按源码相对仓库根目录表示。工具位置决定仓库根目录，所以可以从其他当前目录运行；`--manifest` 相对当前目录解析。`inventory.json` 是生成时的快照，不会自动更新；每次审计请重新执行扫描，比较命令也会重新扫描六个文件，不依赖该快照。

## Worker manifest

```json
{
  "version": 1,
  "routes": [
    { "method": "GET", "path": "/example/:id" },
    { "method": "POST", "path": "/example" }
  ]
}
```

这是说明格式的虚构示例，不是任何已实现 Worker 的声明。每一项都由负责人在 Worker 代码已经支持该方法和路由后明确添加；不要直接把生产清单复制成 manifest 后声称迁移完成。只允许 `version`、`routes` 顶层字段及每项 `method`、`path` 字段；拒绝未知字段（例如 `status: "todo"`）、重复项、非大写方法、非法结构和非 `/` 开头的路径。方法仅接受 GET、POST、PUT、PATCH、DELETE。方法与路径必须**逐字匹配**，不会把通配符视为覆盖、自动改写参数名、统一尾斜杠或大小写。

`compare` 报告 `missing`（每个未覆盖的生产注册，含来源和行号）、`extra`（manifest 中没有对应生产方法+路径的项目）、`unresolved`（不确定项）及汇总。重复的生产注册仍会逐项列在清单中；比较按方法+路径判等，不能证明重复注册背后的所有中间件或处理程序都已迁移。

退出码：

- `0`：`inventory` 无未解析项；或 `compare` 无未覆盖、多余或未解析项。
- `1`：存在未解析项，或者对比存在未覆盖或多余项。
- `2`：参数、读取、JSON、manifest 验证或 JavaScript 解析失败；不会假装清单完整。

## 静态分析边界

扫描的范围严格限定为 `script/render/server.js`、`language-sync.js`、`community-posts.js`、`community-post-interactions.js`、`community-friend-requests.js`、`community-push-subscriptions.js`。支持直接 `app.METHOD`、静态方括号方法、连续的 `app.METHOD(...).METHOD(...)`、字符串、同作用域可静态解析的 `const`、字符串拼接、模板字符串及内联路径数组；数组中未知元素会单独报告，不会丢弃已识别元素。源码语法错误会使命令失败。对动态路径、正则、函数调用、条件式、未知计算方法、前向或可变绑定、缺失参数、`app.route`/`app.all` 及识别到的间接方法引用或 app 别名等，保守输出带源码位置与原因的 `unresolved`，比较不会通过。`app.get` 少于两个参数也报告为未解析，因为可能是 Express 设置读取而非路由注册。

这不是运行时证明，也不是全仓库自动发现器：不判断注册函数是否实际被调用、条件分支是否执行、路由顺序与行为；不推断任意跨文件绑定、对象属性、复杂常量、闭包执行顺序、生成代码或间接调用。`app.use` 挂载的路由、中间件自行响应、Express Router、其他对象名、动态创建/反射调用和不在六个文件中的路由不在扫描覆盖范围内；即使脚本尽力标记可见的间接形式，仍须人工检查这些模式和实际部署。也不检查 HEAD/OPTIONS 等隐式方法、认证、请求/响应、CORS、数据库、数据迁移或安全性。

因此 `passed: true` **只说明显式 manifest 与此静态范围的已解析方法+路径一致**，不是 Worker 实现正确或迁移完成的证明。应结合代码审查、逐端点行为/安全测试及上线验证，绝不能仅凭 Worker 连通性或自动生成的 manifest 认定完成。
