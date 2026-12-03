# BOM 识别与合并 MCP 服务

供智能体平台管理员部署。服务通过 Streamable HTTP 提供一个「合并 BOM」入口。用户提交主表和子表 ZIP，服务自动识别表头、匹配字段、递归展开，并通过平台注入的 `resultUrl` 回写合并 Excel，响应包含映射明细。

## 1. 在 Linux 服务器启动

服务器需要启用 BuildKit 的 Docker Engine 和 Compose。BOM 服务在仓库根 `docker-compose.yml` 的 `bom` 服务中统一管理；请在仓库根目录执行下列命令。首次构建需要访问 Debian 软件源、PyPI、PyTorch CPU 软件源和 Hugging Face。Dockerfile 会从 Hugging Face 下载约 1.21 GB 的 Harrier 权重、分词器和配置文件，校验后写入镜像。容器运行时从镜像内读取 Harrier。

```sh
cp bom-service-v2/.env.example bom-service-v2/.env
# 编辑 bom-service-v2/.env，填写一组模型 API 配置
docker compose up -d --build bom
docker compose logs --tail=30 bom
```

如果服务器使用 Hugging Face 兼容镜像，可在 `.env` 设置 `HARRIER_HF_ENDPOINT`，该镜像需要提供同一个模型仓库和固定提交。模型下载阶段使用 Docker 构建缓存，失败后可重新运行构建命令。

### 服务器配置

在服务器的 `.env`（由 `.env.example` 复制）填写部署参数。表头定位依赖所配置的模型。模板中的密钥留空，实际密钥在服务器配置。

| 使用方式 | 服务器配置 |
|---|---|
| 兼容 Chat Completions 的模型或网关 | 设置 `BOM_LLM_BASE_URL`（例如 `https://gateway.example/v1`）、`BOM_LLM_MODEL` 和服务要求的 `BOM_LLM_API_KEY`。客户端调用基址下的 `/chat/completions`，读取返回消息中的 JSON 对象。若端点拒绝 `response_format`，设 `BOM_LLM_JSON_MODE=false`。 |
| 原 DeepSeek 接入 | 通用模型的地址、名称和密钥留空，设置 `DEEPSEEK_API_KEY`。`DEEPSEEK_MODEL` 可覆盖默认的 `deepseek-v4-flash`。 |

| 其余部署参数 | 用途 |
|---|---|
| `HARRIER_HF_ENDPOINT` | 可选的 Hugging Face 兼容下载镜像。 |

宿主机端口由根 `docker-compose.yml` 的 `bom` 服务固定为 8102。原生运行时，`MCP_HOST` 和 `MCP_PORT` 可由服务环境设置。`HARRIER_MODEL_DIR` 可覆盖本地 Harrier 路径。Docker 的 Debian 源可通过构建参数 `DEBIAN_MIRROR` 覆盖。

模型使用每个工作表前 15 行定位表头。在线复核和模型映射取用的工作簿行值也限制在前 15 行。Harrier 与统计特征在容器本地计算。生成结果时仍按映射处理表头之后的完整明细。

服务通过内网或平台网关接入。根 Compose 默认将 8102 端口绑定在宿主机回环地址。按平台所在的位置选择接入地址：

| 平台后端的位置 | 注册到平台的 URL |
|---|---|
| 与本服务同一台宿主机，后端直接运行 | `http://127.0.0.1:8102/mcp` |
| 同一 Docker 网络中的另一个容器 | `http://bom:8000/mcp`。例如执行 `docker network connect --alias bom 平台现有网络 "$(docker compose ps -q bom)"`，或在平台 Compose 中把两项服务加入同一网络。 |
| 另一台服务器 | 使用团队内网网关转发到此服务后的地址。访问控制由团队网关提供。 |

## 2. 注册合并工具

按 `platform.example.json` 在平台上新建或更新 MCP 服务，选择 Streamable HTTP，按实际环境修改 URL。工具发现只返回 `bom_merge`。从旧版升级时，刷新平台工具清单，并用当前示例更新工具授权和文件参数映射。

工具仅有两个模型必填项：`master_path` 和 `children_zip_path`，在 Agent 侧填写文件空间相对路径，平台按 `file_args` 转为签名下载链接。`resultUrl` 由平台自动注入，保留在工具 schema 中但不进 required；其余参数保持默认。生成文件只写入 `resultUrl`。

调用**立即返回受理**（`{job_id, status:"accepted"}`），合并与写盘在服务后台进行；完成后结果出现在平台「后台记录」里，无需重复提交。一次任务只回写一次：有插入行、或虽无插入行但有记录时，给一个 xlsx（总 BOM + 问题清单）；既无插入行也无记录、或执行失败时给一份结果 JSON。

## 3. 表头和字段识别

输入支持 .xls 和 .xlsx。`.xlsx` 读取的是单元格缓存值（`data_only`）：由程序生成、从未在 Excel/WPS 里打开保存过的子 BOM 没有公式缓存值，公式列会被读成空，请先打开保存一次。服务把每个工作表的前 15 行交给已配置的模型，由模型独立确定主、子 BOM 的工作表和单行表头。Python 校验工作表和行号。模型无法确定或表头超出预览时，工具返回可检查的原因。对于第 16 行及之后的表头，可先把工作簿中的实际表头移至前 15 行。

服务在合并过程中运行统计排序、Harrier 候选补充、在线复核和冲突检查。**子表列与主表列同名（去大小写与标点后相等，且主表内唯一）时直接采纳，不再做数据比对复核**——位置号这类 `1、2、3…` 的短序号与数量列数值撞车，按数值比对会被误判成数量列。其余列仍走统计排序 + 在线复核。实际选用的工作表、表头行和映射决定记录在 `MASTER_HEADER`、`CHILD_HEADER` 和 `FIELD_MAPPING` 中。待确认候选见 `REVIEW_COLUMNS`。候选按列字母标识，`target_column: null` 表示尚未采纳。在线复核结果见 `llm_review`，既有的 `deepseek` 字段仍可读取同一结果。

## 4. 试用 Excel 合并

输入一个主表和一个子 BOM ZIP，ZIP 内可以含子目录。保留每份子 BOM 的物料编号文件名，例如主表某行编号为 PART，子表应命名为 PART.xls 或 PART.xlsx。程序会递归匹配下级编号，也支持版本后缀匹配。文件名有歧义、循环引用、主表已有子项且归属不明等情况会进入审核记录。`未找到子 BOM` 只针对主表行；子表内部的编号没有下级文件属于叶子零件的常态，只计数、不进问题清单。

ZIP 内的单份文件不合法（不同目录重名被拍平、后缀与内容不符、超过 32 MiB）只跳过该文件，并在问题清单记一行「子 BOM 文件被跳过 / 原因」，其余子 BOM 照常合并；整包失败只留给 ZIP 损坏或一份可用文件都没有。表头后没有任何有效行的子表记「子表没有可写入的行」；包内有子 BOM 没被任何主表行引用时，`summary` 末尾提示份数与文件名。

```json
{
  "master_path": "临时空间/主BOM.xls",
  "children_zip_path": "临时空间/子BOM.zip"
}
```

`resultUrl` 由平台注入，模型无需填写；直接调用时必须提供，否则工具报错。

`columns` 是默认模式。模型从主表预览识别物料编号和可选的位置号，并逐份定位子表表头，之后用第 3 节的规则匹配列。需复核的文件会列出 `REVIEW_COLUMNS`。核对后带上 `confirmed_columns` 重新调用，例如 `{"PART.xls":{"B":"C","D":null}}` 表示将子表 B 写入主表 C，跳过子表 D。

### 待确认项（异步下的处理）

待确认项在 `问题清单` 里按列各占一行：`问题类型` 为「列映射待确认」，`列` 是子表列字母（表头），`处理结果` 非关键列为「留空」、关键列为「未合并」。模型从后台记录读到该工作簿后，据此向用户逐项确认；用户回答后，用原始文件参数和 `confirmed_columns` 再调用同一个 `bom_merge`。

待确认只影响对应列：非关键列待确认时其余列照常写入；物料编号或位置号待确认时该份子表本次不产行，但不再记为错误、也不影响其它子表。确认后重调为完整新任务（不缓存上次映射）。

子表中**物料编号为空但其余单元格有值**的行会照常写入总 BOM（多见于编号合并单元格的续行），并在 `问题清单` 记一行「物料编号缺失 / 留空」。这类行不参与展开，也不参与编号重复与「主表已有同编号」判定；位置号为空同样不阻断。

写入总 BOM 的行如果有风险，会**整行字体标红**：物料编号为空、该子表存在未确认列、或该行子树展开时报错。红色只改字体颜色，不动值与公式；具体原因看 `问题清单`。

需要把字段映射也交给模型生成时，可设置 `"mapping_mode":"model"`。该模式可传 `language` 表达描述语言偏好。两种模式都可以传 `exclude` 排除目标列。`aliases` 和 `confirmed_columns` 供 `columns` 使用。这些是单次任务的可选参数。

```json
{"master_path":"临时空间/主BOM.xls","children_zip_path":"临时空间/子BOM.zip","mapping_mode":"model","language":"en"}
```

| 交付物 | 何时出现 | 内容 |
|---|---|---|
| `.xlsx` | 有插入行，或没有插入行但有记录 | 文件名 `{主表名}_{job_id}.xlsx`；主工作表插入合并行（无插入行时原样）；`问题清单` sheet 六列（子 BOM / 行 / 编号 / 列 / 问题类型 / 处理结果）；`summary` 为「合并完成 / 部分完成：N 行…」或「合并结束…」 |
| `.json` | 既无插入行也无记录，或执行失败 | 文件名 `{主表名}_{job_id}.json`；`{status:"success"\|"failed", message, counts}`；`summary` 为「合并结束…」或「失败 · …」 |

`{主表名}` 是主 BOM 的原文件名主干（取签名读 URL 的 `p` 参数末段并去扩展名，非法字符折成 `_`、超长截断 40 字符），取不到时为 `总BOM`。平台落盘时还会在前面补 `{sid}_` 前缀。

调用本身只返回 `accepted`，业务成败看后台记录的标题（平台 meta 的 `status` 恒为 `done`）。缺少或过期的下载链接、无效 ZIP、缺少平台注入的 `resultUrl` 会在受理时以工具错误拒绝；受理后的下载/解析/写盘失败则交付一份失败 JSON。单个输入上限 32 MiB，单次交付上限 5 MiB（超限转失败 JSON）。

### 并发与重启

合并任务单 worker 串行（LibreOffice / Excel COM 都是单实例），队列容量默认 8，可用 `BOM_JOB_QUEUE` 调整；队列满时调用立即以工具错误拒绝，不会「受理了却排不到」。任务状态只在进程内：重启会丢掉已受理但未完成的任务，不恢复、不补记录，日志里只留 `bom.job.accepted`。

## 5. 部署验收

```sh
docker compose exec -T bom python smoke_test.py
```

这条命令使用容器内的模拟模型和临时文件服务，通过 MCP 协议验证：受理即返回、一次任务一次回写、xlsx 内 `问题清单`、表头定位与第 15 行边界、两种映射模式、两级展开、公式引用移动、队列满拒绝、重名 sheet 以及待确认列的列级跳过与确认后重调。部署后可用实际模型端点和真实平台验证业务数据、文件签名与后台记录。

Linux 镜像通过 LibreOffice Calc 打开主表、插入行、另存为 .xlsx。Windows 原生运行时使用现有的 Excel COM 写出脚本，需要安装 Microsoft Excel。复杂 Excel 对象在两种引擎间可能有兼容性差异。新插入行采用子表映射后的单元格值。原主表与子文件均只读。

Harrier 固定使用提交 `f9b9dc8d367d443f2479d27aa5d8d2850c0774ee`，构建时核对权重 SHA-256 `6bb124227f33c3dbf7fbbd38119b2afa8be959e93666d3c9be7142b66708b66c`。[官方模型仓库](https://huggingface.co/microsoft/harrier-oss-v1-0.6b/tree/f9b9dc8d367d443f2479d27aa5d8d2850c0774ee)
