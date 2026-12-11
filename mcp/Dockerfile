FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY bin ./bin
COPY src ./src

ENV NODE_ENV=production
ENV MCP_PORT=8787

EXPOSE 8787

CMD ["node", "bin/sessiontwin-mcp.js", "--http", "--port", "8787"]
