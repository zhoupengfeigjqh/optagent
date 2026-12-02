# 035 快速验证

## 本地（宿主机）

```powershell
cd d:\公司项目\智能体\optagent\bom-service-v2
python -m py_compile mcp_server.py merge_job.py workbook_issues.py service.py office_writer.py file_space.py calc_writer.py smoke_test.py
python workbook_issues.py
```

预期：无语法错误；自检打印 4 组投影结果（空态 / 普通 / 不可序列化 / 超长截断），退出码 0。

## 容器内冒烟（唯一端到端门禁）

```sh
docker compose up -d --build bom
docker compose exec -T bom python smoke_test.py
```

预期：脚本以非零退出码失败时输出具体断言；全绿时最后一行 `PASS: ...`。

## 手工确认（可选）

1. 在平台发起一次 BOM 合并，工具卡片应立即返回 `accepted`（毫秒级）。
2. 等待「后台记录」出现**恰好一条**：标题以「合并完成 / 部分完成 / 失败 · 」开头。
3. 点开条目 → 「打开 / 下载文件」→ 工作簿内可切换 `主表` 与 `问题清单`。
4. 检查 `docker compose logs --tail=50 bom` 的 `bom.job.*` 行，按 `job_id` 串起受理与完成。
