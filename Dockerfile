# iPDF — PDF 뷰어·편집기
#
# 2단계로 나눈 이유:
#   브라우저용 라이브러리(public/vendor)는 저장소에 넣지 않고 node_modules 에서 뽑아 쓴다.
#   그 일에는 devDependencies(pdfjs-dist·pdf-lib 등, 100MB 가까이)가 필요하지만,
#   정작 서버는 Node 내장 모듈만 쓰므로 실행에는 하나도 필요 없다.
#   그래서 1단계에서 뽑아내고, 2단계에는 결과물만 옮겨 담는다.

# ── 1단계: 브라우저용 자산 만들기 ──────────────────────────────
FROM node:22-alpine AS build
WORKDIR /build

COPY package.json package-lock.json ./
# postinstall 이 vendor.js 를 부르는데 이 시점엔 소스가 없으므로 미뤄 둔다
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY scripts/ ./scripts/
COPY public/ ./public/
RUN node scripts/vendor.js

# ── 2단계: 실행용 ────────────────────────────────────────────
FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0

# server.js 는 node:http 등 내장 모듈만 쓴다 — node_modules 를 넣지 않는다
COPY server.js ./
COPY --from=build /build/public ./public

USER node
EXPOSE 3000

# 컨테이너가 살아 있어도 서버가 죽었으면 알 수 있게
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/manifest.webmanifest').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
