FROM oven/bun:1.3

WORKDIR /app

ENV NODE_ENV=production
ENV INSTANCE_DIR=/data
ENV SMITHERS_DB_PATH=/data/smithers.db
ENV DEPLOYMENT_MODE=local_trusted
ENV EXPOSURE=private

COPY apps/server/ ./apps/server/
COPY packages/ ./packages/

RUN printf '%s\n' \
  '{' \
  '  "name": "paperclip-smithers-container",' \
  '  "private": true,' \
  '  "type": "module",' \
  '  "workspaces": ["apps/server", "packages/*"]' \
  '}' > package.json \
  && bun install --production \
  && mkdir -p /data /data/backups

EXPOSE 3100

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3100/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "apps/server/src/index.ts"]
