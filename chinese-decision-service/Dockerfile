# chinese-decision-service：沿用 decis 的 HTTP 契约，只把内核换成 chinese-decision-0.8b。
# 以本地已有的 laya-service 镜像为底，复用其中的 CPU torch / transformers。
# 构建：docker build -t chinese-decision-service chinese-decision-service
# 运行：docker run -d --name optagent-chinese-decision -p 8105:8000 -e DECIS_API_KEY=dev-laya-key chinese-decision-service

FROM laya-service:latest

USER root

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app/src \
    CHINESE_DECISION_MODEL_DIR=/models/chinese-decision-0.8b \
    DECIS_HOST=0.0.0.0 \
    DECIS_PORT=8000

WORKDIR /app

COPY src/decis ./src/decis
COPY src/chinese_decision_service ./src/chinese_decision_service
COPY --chown=10001:10001 models/chinese-decision-0.8b /models/chinese-decision-0.8b
RUN chown -R 10001:10001 /app

USER 10001:10001

EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=3s --start-period=240s --retries=6 \
    CMD env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy \
    python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=2).status==200 else 1)"

CMD ["sh", "-c", "exec uvicorn chinese_decision_service.app:app --host ${DECIS_HOST:-0.0.0.0} --port ${DECIS_PORT:-8000}"]
