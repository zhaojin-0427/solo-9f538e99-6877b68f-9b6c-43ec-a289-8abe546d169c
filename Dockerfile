FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    MOSAIC_DB=/data/mosaic.db \
    PORT=8000

WORKDIR /app

# 先装依赖，利用层缓存
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 复制应用代码
COPY app.py mosaic_core.py seed.py ./
COPY templates ./templates
COPY static ./static
COPY tests ./tests

RUN mkdir -p /data && chown -R nobody:nogroup /data /app
VOLUME ["/data"]
EXPOSE 8000

# 容器内以非 root 运行；/data 由 compose 命名卷挂载
USER nobody

CMD ["python", "app.py"]
