# predictive-maintenance-mcp —— 预测性维护分析 MCP 服务镜像（streamable-http）
#
# 构建（仓库根执行）：
#   docker compose build predictive-maintenance
# 单独构建：
#   docker build -t predictive-maintenance-mcp -f predictive-maintenance-service/Dockerfile predictive-maintenance-service
#
# 服务地址（compose 内网）：http://predictive-maintenance:8000/mcp
# 回写地址 resultUrl 由 agent-backend 按 PUBLIC_BASE_URL 铸造并注入。

FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    MCP_HOST=0.0.0.0 \
    MCP_PORT=8000

WORKDIR /app

COPY requirements.txt ./
# 构建容器直连 pypi.org 常超时，与仓库内其它 Python 服务同口径走阿里云镜像
RUN pip config set global.index-url https://mirrors.aliyun.com/pypi/simple/ \
  && pip config set global.trusted-host mirrors.aliyun.com \
  && pip install -r requirements.txt

COPY mcp_server.py service.py pipeline.py config.py data.py signal_features.py health.py \
     rul.py diagnose.py recommend.py output.py file_io.py ./

EXPOSE 8000

CMD ["python", "mcp_server.py"]
