# Production image: builds the React app and the API, then serves both from one Node process.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app ./
WORKDIR /app/server
EXPOSE 4000
CMD ["node", "dist/src/index.js"]
