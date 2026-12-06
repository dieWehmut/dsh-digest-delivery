# Fixtures

- `digest.json`：四个中文条目、长摘要、正文、额外字段和四个独立 URL；实际 PDF 测试应至少产生两页。
- `empty-summary.json`：单个条目、空摘要，用于验证“暂无摘要”占位。

fixture 仅含虚构数据。测试中的 OneBot 响应和 transport 全部在内存内构造，不访问真实网络。
