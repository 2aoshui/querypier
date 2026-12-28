# QueryPier · 栈桥

一个把 SSH 终端、SFTP、SQL 查询和数据管理放在同一窗口的桌面客户端。Query 指查询，Pier 指码头。你可以在一个标签页里检查服务器，在另一个标签页里查看数据。

![QueryPier 查询工作区](docs/workspace.png)

## 在 Windows 上打开

如果已经构建了本地版本，双击 `release\QueryPier-win32-x64\QueryPier.exe`。可执行文件依赖同目录的资源，移动时请保留整个文件夹。

源码运行需要 Node.js 24 和 npm。在项目根目录执行以下命令。

```powershell
npm ci
npm start
```

首次启动会在应用数据目录建立两份 SQLite 示例库，并自动运行订单查询。启动不会连接已保存的远程服务器。示例库里的写入会保留，下次打开时可以继续操作。

## 用示例库跑一次同步

1. 打开「零售示例库」，单击左侧表名查询数据，展开箭头可以查看字段。
2. 在「同步」中选择「数据同步」。源表选 `orders`，目标连接选「同步目标库」。
3. 单击「预览差异」。新建示例库会显示新增 120 行、更新 1 行。确认目标后，勾选写入并执行。
4. 再次预览，新增与更新都应为 0。切换到「结构同步」，选择 `customers` 表，可以预览补充 `tier` 字段的 SQL。

![数据同步预览](docs/sync.png)

## 连接与功能

| 类型 | 可以做什么 | 使用说明 |
| --- | --- | --- |
| SSH | 密码或私钥认证、交互终端、SFTP 单文件传输、可选 Linux CPU 和内存监控 | [终端与文件](docs/ssh.md) |
| MySQL、SQLite | 表和视图浏览、SQL 编辑与补全、格式化、查询、导入导出、单表同步 | [SQL 工作区](docs/sql.md) |
| Redis | 扫描文本键、查看数据类型、发送单条命令、导出结果 | [Redis 命令](docs/nosql.md#redis) |
| Elasticsearch | 浏览索引、编辑 HTTP 请求和 JSON 查询、查看及导出命中文档 | [Elasticsearch 请求](docs/nosql.md#elasticsearch) |

- 单击「新建连接」可以测试并保存连接。通过「工作台」管理配置，已连接的项目需先断开再编辑或删除。
- `Ctrl+N` 新建连接，`Ctrl+T` 在当前数据库新建查询，`Ctrl+B` 切换侧栏。终端中优先保留 Shell 快捷键。
- `Ctrl+Enter` 运行选中内容，未选中时运行整个编辑器。每次一条语句。`Ctrl+S` 将查询另存为文件。历史记录只保留在当前标签内，关闭标签会丢失未保存的内容。
- 点击表头排序，双击单元格复制。导出 CSV 或 JSON 包含筛选后的全部结果页，查询最多展示 1,000 行。大表应分段查询导出。
- 导入会向已有表追加数据。导入与同步各限 10,000 行、16 MiB。只在同类型数据库间同步同名表，结构同步支持建表及补列，数据同步按主键新增或更新，保留目标独有记录。复杂索引、触发器、外键和已有字段类型需另外处理。
- 同一连接的查询标签共享数据库会话。使用 `USE` 或手动开启事务会影响其他标签。请先核对实际数据库、备份目标，然后执行写入。编辑器可直接执行账号权限范围内的操作，写入提示仅辅助确认，建议用只读账号浏览生产数据。

## 本地数据

Windows 上默认存放在 `%APPDATA%\QueryPier\`。连接名称、主机、用户、路径等保存在 `profiles.json`，SSH 主机指纹放在 `known-hosts\`，示例数据为 `pier-demo.sqlite` 和 `pier-replica.sqlite`。默认不保存密码。勾选记住密码时使用 Electron safeStorage，系统加密存储不可用时拒绝保存密码。SSH 私钥只记录所选文件的路径。

请勿提交应用数据目录、私钥、连接文件或真实导出数据。项目的 `.gitignore` 已排除依赖、构建产物、常见密钥与本地数据库文件。发布前需要自行选择项目许可证、核查依赖分发要求，并在自己的测试环境验证服务版本。

## 开发和验证

应用使用 Electron、React、TypeScript、CodeMirror 和 xterm.js。桌面主进程负责文件选择、凭据、SSH 和 SFTP，数据库连接和查询运行在工作线程中。渲染进程通过预加载脚本提供的有限接口访问本机功能。无需额外启动 HTTP 服务。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 监听前端文件，重新构建后按 Ctrl+R 刷新。改主进程需重启 |
| `npm run check` | TypeScript 检查 |
| `npm test` | SQLite、文件、配置、SSH 回环及 Redis、ES 协议测试 |
| `npm run smoke` | 用临时用户目录启动桌面端，验证数据库操作和 SSH 文件往返 |
| `npm run pack:win` | 构建 Windows x64 目录版，替换已有的同名构建目录 |

第一版参考了 [MeatShell](https://github.com/yituorou/meatshell) 的会话与终端工作流以及 [Navicat](https://www.navicat.com.cn/products/navicat-premium-feature-matrix) 的数据库操作方式。代码独立实现。暂未覆盖远程桌面、端口转发、终端分屏、跨引擎迁移和计划任务。
