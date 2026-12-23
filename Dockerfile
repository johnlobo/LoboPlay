# Node ejecuta el TypeScript tal cual: no hay paso de build. Primero, los tests.
FROM node:24-alpine AS test
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run check && npm test && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=test /app/package.json ./
COPY --from=test /app/node_modules ./node_modules
COPY --from=test /app/src ./src
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8787/health || exit 1
CMD ["node", "src/main.ts"]
