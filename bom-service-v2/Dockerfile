FROM python:3.12-slim-bookworm AS office
ENV DEBIAN_FRONTEND=noninteractive PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
ARG DEBIAN_MIRROR=https://deb.debian.org
RUN sed -i "s|http://deb.debian.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=2 update && apt-get -o Acquire::Retries=2 install -y --no-install-recommends \
    libreoffice-calc python3-uno fonts-dejavu-core fonts-wqy-zenhei libgomp1 \
    && rm -rf /var/lib/apt/lists/*

FROM python:3.12-slim-bookworm AS python-deps
RUN python -m venv /opt/bom
ENV PATH="/opt/bom/bin:${PATH}" PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_DEFAULT_TIMEOUT=90 PIP_RETRIES=5
COPY requirements.txt .
RUN python -m pip install --no-cache-dir pip==25.3 \
    && python -m pip install --no-cache-dir --resume-retries 10 --index-url https://download.pytorch.org/whl/cpu torch==2.7.1 \
    && python -m pip install --no-cache-dir -r requirements.txt

FROM python-deps AS harrier
ARG HARRIER_HF_ENDPOINT=https://huggingface.co
ENV HF_HUB_DISABLE_IMPLICIT_TOKEN=1 HF_HUB_ETAG_TIMEOUT=30 HF_HUB_DOWNLOAD_TIMEOUT=90
RUN --mount=type=cache,target=/root/.cache/huggingface,sharing=locked <<'PY'
#!/opt/bom/bin/python
from hashlib import file_digest
import os
from pathlib import Path
from shutil import copyfile

from huggingface_hub import snapshot_download

revision = "f9b9dc8d367d443f2479d27aa5d8d2850c0774ee"
files = [
    "README.md", "added_tokens.json", "chat_template.jinja", "config.json",
    "merges.txt", "model.safetensors", "special_tokens_map.json",
    "tokenizer.json", "tokenizer_config.json", "vocab.json",
]
snapshot = Path(snapshot_download(
    repo_id="microsoft/harrier-oss-v1-0.6b", revision=revision,
    endpoint=os.environ["HARRIER_HF_ENDPOINT"], allow_patterns=files, token=False,
))
missing = [name for name in files if not (snapshot / name).is_file()]
if missing:
    raise SystemExit(f"Missing Harrier files: {missing}")
with (snapshot / "model.safetensors").open("rb") as weights:
    if file_digest(weights, "sha256").hexdigest() != "6bb124227f33c3dbf7fbbd38119b2afa8be959e93666d3c9be7142b66708b66c":
        raise SystemExit("Harrier weights failed SHA-256 verification")
destination = Path("/opt/harrier")
destination.mkdir()
for name in files:
    copyfile(snapshot / name, destination / name)
PY

FROM office AS server
ENV PATH="/opt/bom/bin:${PATH}"
WORKDIR /app
COPY --from=python-deps /opt/bom /opt/bom
COPY engine/ engine/
COPY mcp_server.py service.py file_space.py office_writer.py calc_writer.py merge_job.py job_queue.py workbook_issues.py smoke_test.py ./
COPY --from=harrier /opt/harrier/ models/harrier-oss-v1-0.6b/
RUN useradd --create-home --uid 10001 bom && mkdir -p /cache && chown bom:bom /cache
ENV MCP_HOST=0.0.0.0 MCP_PORT=8000 HF_HUB_OFFLINE=1 TOKENIZERS_PARALLELISM=false BOM_LLM_CACHE_DIR=/cache
USER bom
EXPOSE 8000
CMD ["python", "mcp_server.py"]
