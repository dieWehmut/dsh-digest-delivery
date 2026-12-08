# dsh-digest-delivery

[![CI](https://github.com/dieWehmut/dsh-digest-delivery/actions/workflows/ci.yml/badge.svg)](https://github.com/dieWehmut/dsh-digest-delivery/actions/workflows/ci.yml)

独立、无框架的 Node.js ESM 包：把 digest 格式化为中文纯文本，生成可检索、可分页、带可点击原链接的 PDF，并通过 OneBot HTTP API 投递到群聊或私聊。

- 包名 / 版本：`dsh-digest-delivery@0.2.0`
- 运行时：Node.js **22 或更新版本**（ESM）
- 许可证：MIT
- 仓库：https://github.com/dieWehmut/dsh-digest-delivery

## 安装

本包通过 GitHub Release 的 npm 格式 tarball 分发，不依赖 npm registry 中的同名包。发布 `v0.2.0` 后可安装：

```sh
npm install https://github.com/dieWehmut/dsh-digest-delivery/releases/download/v0.2.0/dsh-digest-delivery-0.2.0.tgz
```

也可下载后使用本地 tarball 的绝对路径。安装时应核对 Release 对应的提交和资产 SHA-256；与摘要插件一起安装时必须显式包含本包，不能只依赖 optional peer 自动解析。

PDF 渲染使用锁定版本 PDFKit。默认中文字体为：

```text
/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc
```

Debian/Ubuntu 可安装 `fonts-noto-cjk`。也可用 `fontPath` 或环境变量 `DSH_DIGEST_FONT_PATH` 指定其他字体。环境变量优先于内置默认值，函数参数 `fontPath` 优先于环境变量。对 Noto Serif CJK 的 TTC，库会显式选择简体中文字型 `NotoSerifCJKsc-Regular`。

## 数据模型

```js
const digest = {
  title: 'AI 每日摘要',
  source: '我的 RSS 聚合器',
  generatedAt: '2026-12-05T08:00:00.000Z',
  items: [{
    title: '一条中文新闻',
    source: '示例站点',
    publishedAt: '2026-12-05T07:00:00.000Z',
    summary: '摘要可以是空字符串；输出会显示“暂无摘要”。',
    url: 'https://example.com/article/1',
    body: '可选正文，会进入 PDF，但不会进入文本消息。',
    extraFields: { 作者: 'Alice', 标签: ['AI', '开源'] },
  }],
};
```

`generatedAt` 必须是非空字符串或 `Date`。`publishedAt` 可选：接受字符串、`Date`、`null` 或直接省略；缺失、`null` 或空白时，文本与 PDF 都渲染「发布时间：未知」，**不会**用生成时间或抓取时间冒充。字符串按原样展示，不做隐式时区转换。`url` 必须是 HTTP(S) 绝对 URL。`items` 至少一条。`extraFields` 和未识别的 item 字段被允许；只有 `extraFields` 会附加到文本和 PDF，完整 `body` 只进入 PDF。

所有原始条目先通过完整校验，再按 WHATWG URL 规范化结果稳定去重并保留第一次出现的内容；默认端口等价形式（如 `https://example.com:443/a` 与 `https://example.com/a`）视为同一链接，不同路径、查询参数或 fragment 不去重。只生成本次调用的去重视图，不修改调用方对象，也不做跨请求或全局缓存。文本、PDF 和投递共用这一时机。

完整示例见 [fixtures/digest.json](fixtures/digest.json)，空摘要见 [fixtures/empty-summary.json](fixtures/empty-summary.json)。

## 纯文本

```js
import { formatDigestText } from 'dsh-digest-delivery';

const text = formatDigestText(digest, { maxChars: 4000 });
```

`maxChars` 默认 12,000，按 Unicode code point 计数；超长时末尾加省略号。文本包含 digest 标题、来源、生成时间，以及每条目的标题、来源、发布时间（取不到时为「未知」）、摘要、`extraFields` 和原链接。

## 内存 PDF / 保存 PDF

```js
import { createDigestPdf, renderPdfBuffer } from 'dsh-digest-delivery';

const buffer = await renderPdfBuffer(digest);
// 可显式指定：await renderPdfBuffer(digest, { fontPath: '/path/to/font.ttf' });

const sameBuffer = await createDigestPdf(digest, {
  outputPath: './output/digest.pdf',
});
```

两个函数都 resolve 为 `Buffer`。`createDigestPdf` 先完整生成内存 PDF，再在同目录写临时文件并原子重命名；渲染或写入失败会 reject，不留下半成品，也不会因渲染失败覆盖已有目标文件。PDF 使用 A4，自动分页，并包含页码、标题、来源、时间、摘要、额外字段、可选正文和可点击的原链接。

## OneBot 投递

**默认只允许回环地址上的明文 HTTP**：`localhost`、`127.0.0.1` 或 `::1`。如确需访问远端 OneBot 或 HTTPS，必须逐项显式传入 `allowRemote: true`：

```js
await deliverDigest(digest, {
  mode: 'text',
  endpoint: 'https://onebot.example.com',
  allowRemote: true,
  token: process.env.ONEBOT_TOKEN,
  groupId: 123456,
});
```

远端明文 HTTP 会暴露 token 和消息内容；请优先使用 HTTPS。即使允许远端，仍只支持 `http:`/`https:`，并禁止 URL 内嵌凭证、query 和 fragment。

```js
import { deliverDigest } from 'dsh-digest-delivery';

// 群文本
const textResult = await deliverDigest(digest, {
  mode: 'text',
  endpoint: 'http://127.0.0.1:3000',
  token: process.env.ONEBOT_TOKEN,
  groupId: 123456,
  timeoutMs: 10_000,
  maxChars: 4000,
});

// 私聊 PDF：函数内部自动 renderPdfBuffer，再上传
const pdfResult = await deliverDigest(digest, {
  mode: 'pdf',
  endpoint: 'http://127.0.0.1:3000',
  token: process.env.ONEBOT_TOKEN,
  userId: 987654,
  filename: '每日摘要.pdf',
  fontPath: process.env.DSH_DIGEST_FONT_PATH,
  timeoutMs: 20_000,
  maxAttempts: 3,
  retryDelayMs: 200,
});
```

`groupId` 与 `userId` 必须且只能提供一个。对应动作如下：

| mode | 群聊 | 私聊 |
| --- | --- | --- |
| `text` | `send_group_msg` | `send_private_msg` |
| `pdf` | `upload_group_file` | `upload_private_file` |

token 通过 `Authorization: Bearer <token>` 发送。PDF 使用 OneBot/LLBot 可识别的 `base64://<Base64 数据>` `file` 参数及 `name`，不是 multipart 表单；请确认 OneBot 实现支持 base64 文件上传。默认文件名由标题和日期生成，可用 `filename`（必须是 `.pdf` 基名）覆盖。

若已生成 PDF，可传 `pdf: Buffer` 跳过渲染；输入必须通过 PDF 文件头检查。这只跳过渲染，仍会在 `deliverDigest` 内上传。

成功 resolve 示例：

```js
{
  ok: true,
  mode: 'pdf',
  action: 'upload_group_file',
  target: 'group',
  groupId: 123456,
  filename: 'AI 每日摘要-2026-12-05.pdf',
  retcode: 0,
  data: { file_id: '...' },
  confirmation: 'confirmed',
}
```

成功结果另含实际 `attempts` 和固定为 `confirmed` 的 `confirmation`。仅接受同步成功且带非 null `data` 的 OneBot 结果；`status: "async"`（即使 `retcode: 0` 或 `data` 非空）、缺失 `data` 和 `data: null` 都拒绝，绝不伪报送达。同步成功也不保证真实 QQ 客户端已收到；异步结果需业务方查询或订阅最终状态后再处理。

失败 **不会伪报成功**：Promise reject 为 `DeliveryError`（网络/HTTP/OneBot/解析/响应限制），包含稳定的 `code`，以及可用的 `action`、`details`、`cause`；`details.attempts` 记录已发起次数。输入校验和字体检查使用描述性的 `TypeError` 或 `FONT_NOT_FOUND` 错误。调用方应捕获错误，并向用户展示失败原因。自动重试可能让超时或 5xx 之前的消息已送达，业务方若要求端到端幂等，仍需在 OneBot 服务端或消费端去重。

主要错误码：`TIMEOUT`、`TRANSPORT_ERROR`、`HTTP_ERROR`、`ONEBOT_ERROR`、`ONEBOT_ASYNC_PENDING`、`INVALID_ONEBOT_DATA`、`INVALID_JSON`、`INVALID_ONEBOT_RESPONSE`、`INVALID_RETCODE`、`RESPONSE_TOO_LARGE`、`FONT_NOT_FOUND`、`PDF_RENDER_FAILED`。

### 严格响应、超时与大小限制

- 默认全部尝试和重试等待共享整体 15 秒截止时间，可配置 `timeoutMs`（最多 300 秒）；超时时触发中止信号并取消慢响应读取。
- 默认最多 3 次尝试（`maxAttempts`，1–10），仅重试 `TIMEOUT`、`TRANSPORT_ERROR` 和 HTTP 408/425/429/500/502/503/504；业务错误、解析错误及永久性 HTTP 错误立即失败。
- `retryDelayMs` 默认 200 ms，按 200/400/800… 指数增长，尊重合法的 `Retry-After` 最小等待值；设为 `maxAttempts: 1` 禁用重试，`retryDelayMs: 0` 禁用主动等待。PDF 在任何尝试之前只生成一次，重试复用完全相同的 base64 请求体。
- 响应默认最多 64 KiB，可配置 `maxResponseBytes`（最多 1 MiB）；同时检查 Content-Length 和实际流式字节数。
- 响应必须是 UTF-8 JSON 对象、HTTP 2xx，并带 number 类型的整数 `retcode: 0`；不接受字符串数字。`status` 若存在只能是 `ok` 或 `async`，但 `async` 一律以 `ONEBOT_ASYNC_PENDING` 拒绝。成功结果还必须含非 null `data`，否则以 `INVALID_ONEBOT_DATA` 拒绝。
- `base64://` 文件 URI 必须是非空、规范带 padding 的 Base64；拒绝路径、data URI、换行、非法/多余 padding 和未补齐的尾部，解码后再次编码必须完全一致。默认要求解码内容以 `%PDF-` 开头。
- 不接受重定向、URL 内嵌凭据、query 或 fragment。endpoint 可带 base path，例如 `http://127.0.0.1:3000/onebot`。

### 注入 transport（无真实网络测试）

```js
const calls = [];
const result = await deliverDigest(digest, {
  mode: 'text',
  endpoint: 'http://127.0.0.1:3000',
  groupId: 123456,
  transport: (request) => {
    calls.push(request);
    // request: { url, action, params, headers, body, timeoutMs, signal }
    return new Response(JSON.stringify({
      status: 'ok', retcode: 0, data: { message_id: 1 },
    }));
  },
});
```

transport 的第二参数是标准 fetch `RequestInit`。第一个参数包含便于测试的完整结构化请求；标准 `fetch` 是默认 transport。所有测试都使用此注入点，不需要 OneBot 服务或真实网络。

## API 摘要

完整 TypeScript 声明在 [types/index.d.ts](types/index.d.ts)，导出如下：

- `formatDigestText(digest, { maxChars } = {}): string`
- `renderPdfBuffer(digest, { fontPath } = {}): Promise<Buffer>`
- `createDigestPdf(digest, { outputPath, fontPath } = {}): Promise<Buffer>`
- `deliverDigest(digest, options): Promise<DeliveryResult>`
- `encodeBase64FileUri(pdf): string`、`decodeBase64FileUri(uri, { requirePdf } = {}): Buffer`
- `encodeBase64FileUri(pdf): string`、`decodeBase64FileUri(uri, { requirePdf } = {}): Buffer`
- `DeliveryError` 及默认常量 `DEFAULT_MAX_CHARS`、`DEFAULT_FONT_PATH`、`DEFAULT_TIMEOUT_MS`、`DEFAULT_MAX_RESPONSE_BYTES`、`DEFAULT_MAX_ATTEMPTS`、`DEFAULT_RETRY_DELAY_MS`

## 开发与发布

```sh
npm ci
npm test
npm run test:coverage
npm run check
npm run pack:check
```

测试依赖 `pdfjs-dist` 真正解析 PDF 中文、来源/发布时间、完整正文、分页和链接注释；不是只比较二进制文件。异步/空结果、超时和失败均验证不进入调用方的成功去重写入；上层可用共享 digest ID 做端到端去重，模块本身不持久化去重状态。CI 在 Node 22、24 上运行并验证 `npm pack` 内容。release workflow 在推送 `v*` 标签时执行完整测试、打包并用 GitHub CLI 创建含 tarball 的 GitHub Release；它不自动发布 npm，也不生成 Git 提交。

## License

[MIT](LICENSE) © 2026 dieWehmut
