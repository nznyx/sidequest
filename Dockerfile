FROM node:24-alpine
WORKDIR /app
RUN mkdir data && chown node:node data
COPY package.json ./
COPY server/ ./server/
COPY dist/ ./dist/
ENV HOST=0.0.0.0
USER node
CMD ["node", "server/index.js"]
