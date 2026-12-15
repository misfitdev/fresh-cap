FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY download.py discover.py loom_api.py restore.py import_staged.py handoff.py pipeline.py ./
USER 65532:65532
ENTRYPOINT ["python", "-u", "/app/download.py", "download"]
