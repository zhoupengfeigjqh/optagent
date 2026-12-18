# knowledge-service：BGE-M3（CPU）+ Milvus + FastMCP（streamable-http）单镜像
#
# 构建： docker build -t knowledge-service .
# 运行： 见同目录 docker-compose.yml（会一起起 etcd / minio / milvus 2.6.27）
# 端点： REST  http://<宿主机IP>:8105/{health,search,ingest,delete,embed,parse}
#        MCP   http://<宿主机IP>:8105/mcp
#
# 注意：官方 PyPI 的 linux torch 默认带 CUDA 运行库（镜像会多几 GB），这里强制装 CPU 版；
#       download.pytorch.org 不通时，改用阿里云镜像（它是普通目录页，只能用 -f 不能用 --index-url）：
#       docker compose build --build-arg TORCH_FIND_LINKS=https://mirrors.aliyun.com/pytorch-wheels/cpu/

FROM python:3.11-slim

ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
ARG TORCH_FIND_LINKS=

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HF_HOME=/models/hf \
    KB_HOST=0.0.0.0 \
    KB_PORT=8000

WORKDIR /app

# apt / pip 源指向阿里云（与仓库其它 Python 服务同一原因：构建容器直连官方源会超时）
RUN sed -i 's/deb.debian.org/mirrors.aliyun.com/g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || \
    sed -i 's/deb.debian.org/mirrors.aliyun.com/g' /etc/apt/sources.list
# libgomp1：onnxruntime；libgl1 / libglib2.0-0 / libxcb1：RapidOCR 依赖的 opencv
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 libgl1 libglib2.0-0 libxcb1 \
    && rm -rf /var/lib/apt/lists/*

RUN pip config set global.index-url https://mirrors.aliyun.com/pypi/simple/ \
    && pip config set global.trusted-host mirrors.aliyun.com

COPY requirements.txt ./
RUN if [ -n "$TORCH_FIND_LINKS" ]; then \
        pip install --no-cache-dir torch -f "$TORCH_FIND_LINKS"; \
    else \
        pip install --no-cache-dir torch --index-url "$TORCH_INDEX_URL"; \
    fi \
    && pip install --no-cache-dir -r requirements.txt

COPY app ./app
# 模型缓存 / 本地权重目录（compose 挂载 ./models:/models 持久化）
RUN mkdir -p /models

EXPOSE 8000

CMD ["python", "-m", "app.main"]
