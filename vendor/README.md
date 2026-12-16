# vendor/

受控第三方 tarball，避免构建依赖外部 CDN 可用性。

## xlsx-0.20.3.tgz（SheetJS Community Edition）

- 来源：SheetJS 官方分发 https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz
  （SheetJS 官方文档推荐 vendoring：下载 tarball 入仓后用 `file:` 引用；
  npm registry 上的 xlsx 只到 0.18.5，不要改回 registry 版本。）
- 引用：`backend/package.json` 与 `frontend/package.json` 的
  `"xlsx": "file:../vendor/xlsx-0.20.3.tgz"`。
- 完整性：sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==
  （与原 package-lock.json 中 CDN 条目的 integrity 一致，2026-12-16 校验。）
- 升级：从官方 CDN 下载新版 tarball 放本目录，改两处 `file:` 引用与本文件
  的版本/integrity，跑 `npm install --package-lock-only` 更新 lock，再构建验证。
- 许可证：Apache-2.0（见 tarball 内 LICENSE）。
