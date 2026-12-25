FROM mcr.microsoft.com/playwright:v1.49.0-noble

WORKDIR /app

COPY package.json yarn.lock* ./
RUN yarn install --frozen-lockfile || yarn install

COPY . .

ENV NODE_ENV=production
EXPOSE 10000

CMD ["node", "server.js"]
