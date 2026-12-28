# Redis 和 Elasticsearch

主机一栏填写域名或 IP 地址，端口单独填写。使用 TLS 时需要有效的服务端证书。访问启用认证的服务时，建议使用 TLS 和权限受限的账号。

每次运行一条命令或一个请求。查询页执行真实的读写操作，超时后请先确认服务端状态，再决定是否重试。连接和查询有 15 秒时限，结果表最多保留 1,000 行。

## Redis

使用单节点 RESP2 连接，常用端口为 `6379`。数据库编号留空时选用 0。支持仅密码和用户名加密码两种认证方式，连接时用 `PING` 验证。

对象栏通过 [SCAN](https://redis.io/docs/latest/commands/scan/) 和 `TYPE` 读取最多 500 个文本键，最多扫描 20 页。浏览对象需要相应权限。目前使用 UTF-8 文本模式，不适合二进制键值。若要按模式查找更多键，可在编辑器逐条运行以下命令。

```text
SCAN 0 MATCH order:* COUNT 100
GET "order:2026 001"
HSCAN "customer:42" 0 COUNT 100
ZRANGE "chart" 0 19 WITHSCORES
```

游标查询会显示“下一游标”。将它替换到命令的游标位置继续查询，直到游标返回 0。中间可能出现空页。双引号使用 JSON 转义，单引号可包裹 JSON 字符串。

当前仅支持单条命令，不支持订阅、`MONITOR`、多命令事务，切换账号或数据库需更改连接设置。请求超时会断开连接。结果表文本上限为 8 MiB，但客户端仍需接收整个服务端响应。建议优先使用带范围或数量限制的命令。

## Elasticsearch

使用 HTTP 或 HTTPS，常用端口为 `9200`。支持匿名访问和 HTTP Basic 认证。连接时读取 `GET /`，对象列表使用 [CAT indices](https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-cat-indices)，最多显示 500 个索引。数据库字段可以填索引匹配模式，例如 `logs-*`，仅用于筛选对象列表。查询中需显式指定路径。

首行写方法和以 `/` 开头的集群内路径，按需从第二行开始输入 JSON。支持 GET、POST、PUT、DELETE、HEAD，不跟随重定向。

```http
GET /logs-*/_search
{
  "size": 20,
  "query": {
    "match_all": {}
  }
}
```

带正文的 GET 只接受 `_search`、`_count` 和 `_mget`，客户端会使用对应的 POST 请求。单个响应上限为 8 MiB。命中文档的 `_source` 会展开一层，嵌套对象和数组以 JSON 文本展示。要查看聚合结果，可在请求中指定 `"size": 0`。

## 结果导出

CSV 使用带 BOM 的 UTF-8，含表头。未加引号的 `\N` 表示 SQL NULL，`"\N"` 表示同名文本，空字段表示空字符串。为减少电子表格执行公式的风险，公式型文本会加上单引号前缀。若需保留原始文本，请导出 JSON。

两种格式均导出当前结果表，包括已展开的文档字段。导出的内容不包含 Redis TTL、索引映射等元数据。文件导入、结构同步与数据同步适用于 MySQL 和 SQLite。
