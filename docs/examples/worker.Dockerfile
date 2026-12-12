FROM node:24-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates bash \
 && rm -rf /var/lib/apt/lists/*

RUN npm install -g @anthropic-ai/claude-code @github/copilot

RUN curl -fsS https://cursor.com/install | bash \
 && ln -s /root/.local/bin/cursor-agent /usr/local/bin/cursor-agent
