FROM node:22-alpine

WORKDIR /app

COPY package.json LICENSE README.md ./
COPY bin ./bin
COPY src ./src
COPY fixtures ./fixtures

USER node

CMD ["node", "/app/bin/cohorra-mcp.js"]
