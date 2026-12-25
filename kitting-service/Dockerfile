FROM python:3.12-slim-bookworm AS deps
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app
COPY requirements.txt .
RUN python -m pip install --only-binary=:all: --no-cache-dir -r requirements.txt && python -m pip check

FROM deps AS service
RUN mkdir /exchange && chown 10001:10001 /exchange
COPY app/ ./
COPY examples/ ./examples/
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=12s --retries=3 CMD ["python","-c","from urllib.request import urlopen; urlopen('http://127.0.0.1:8000/healthz',timeout=3).read()"]
CMD ["python", "server.py"]
