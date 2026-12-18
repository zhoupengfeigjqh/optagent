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
#
# 源速口径（2026-12-18 实测本机）：aliyun 仅 ~60KB/s，tencent / huaweicloud ~4-19MB/s，
#       download.pytorch.org ~25MB/s；因此 apt/pip 默认改走腾讯云，torch 默认走官方 CPU 索引。

FROM python:3.11-slim

ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
ARG TORCH_FIND_LINKS=
ARG APT_MIRROR=mirrors.cloud.tencent.com
ARG PIP_INDEX_URL=https://mirrors.cloud.tencent.com/pypi/simple/
ARG PIP_TRUSTED_HOST=mirrors.cloud.tencent.com

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HF_HOME=/models/hf \
    KB_HOST=0.0.0.0 \
    KB_PORT=8000

WORKDIR /app

# apt / pip 源指向腾讯云（官方源直连会超时，阿里云实测仅 ~60KB/s）；可用 build-arg 覆盖
RUN sed -i "s/deb.debian.org/${APT_MIRROR}/g" /etc/apt/sources.list.d/debian.sources 2>/dev/null || \
    sed -i "s/deb.debian.org/${APT_MIRROR}/g" /etc/apt/sources.list
# libgomp1：onnxruntime；libgl1 / libglib2.0-0 / libxcb1：RapidOCR 依赖的 opencv
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 libgl1 libglib2.0-0 libxcb1 \
    && rm -rf /var/lib/apt/lists/*

RUN pip config set global.index-url "${PIP_INDEX_URL}" \
    && pip config set global.trusted-host "${PIP_TRUSTED_HOST}"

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
