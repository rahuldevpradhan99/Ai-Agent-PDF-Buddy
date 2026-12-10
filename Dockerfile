FROM node:24-slim

WORKDIR /app

ENV API_PORT=4000
ENV API_INTERNAL_URL=http://127.0.0.1:4000
ENV DATA_DIR=/app/data
ENV PORT=3000

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci --include=dev

COPY packages ./packages
COPY apps ./apps

RUN npm run build && mkdir -p /app/data

ENV NODE_ENV=production

EXPOSE 3000

CMD ["npm", "run", "start"]
