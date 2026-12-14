FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pip python3-venv build-essential \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN python3 -m pip install --break-system-packages --no-cache-dir -r requirements.txt

COPY . .
ENV HOST=0.0.0.0 PORT=8080 PYTHON_BIN=python3
EXPOSE 8080
CMD ["node", "backend/server.mjs"]
