FROM node:26-slim
WORKDIR /app
RUN npm install --global pnpm@12.31.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
USER 1000:1000
ENV HOST=0.0.0.0
CMD ["node", "dist/server/entry.mjs"]
