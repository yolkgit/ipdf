FROM node:22-bookworm-slim

# better-sqlite3 네이티브 빌드에 필요
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# pdf.js / pdf-lib 브라우저 자산을 node_modules에서 public/vendor로 복사
RUN npm run vendor

ENV PORT=3000
EXPOSE 3000
CMD ["node", "server/index.js"]
