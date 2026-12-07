# Multi-stage Dockerfile for Azure Container Apps (Node 22, non-root)
FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY tests ./tests
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=builder /app/dist ./dist
COPY tenants ./tenants
RUN chown -R node:node /app
USER node
EXPOSE 8080
CMD ["node", "dist/src/server.js"]
