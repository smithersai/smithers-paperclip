FROM oven/bun:1.3

WORKDIR /app

ENV NODE_ENV=production
ENV INSTANCE_DIR=/data

COPY server/ ./server/
COPY packages/ ./packages/

RUN printf '%s\n' \
  '{' \
  '  "name": "paperclip-smithers-container",' \
  '  "private": true,' \
  '  "type": "module",' \
  '  "workspaces": ["server", "packages/*", "packages/adapters/*"]' \
  '}' > package.json \
  && bun install --production \
  && mkdir -p /data

EXPOSE 3100

CMD ["bun", "server/src/index.ts"]
