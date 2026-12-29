# 齐套预测 MCP｜双表直读轻量源码版

在解压后的 kitting-service 目录内执行。使用 Docker Compose，首次构建需要联网。

```sh
docker compose build
docker compose up -d --no-build
docker compose ps
```

- 基础镜像 [Docker Hub 官方 Python 3.12 slim-bookworm](https://hub.docker.com/_/python/tags?name=3.12-slim-bookworm)，引用为 docker.io/library/python:3.12-slim-bookworm。
- Python 依赖按 requirements.txt 锁定，从 [PyPI](https://pypi.org/simple/) 下载。
- 业务镜像 kitting-asrs:3.1.0-excel-lite 由本地构建，无需下载业务镜像包。未上传到公共镜像仓库。

默认健康检查 http://127.0.0.1:8108/healthz ，MCP 地址 http://127.0.0.1:8108/mcp 。如端口被占用，可将 .env.example 复制为 .env 并调整 MCP_PORT。对外监听时按原服务要求配置 MCP_TOKEN。

工具 kitting_preparation 每次读取两份 .xlsx 文件，工作表名称分别为“生产订单备料”和“库存”。沿用平台签名下载和文件回写。换批无需配置快照或重启。原四张结果表及列序保持不变。
