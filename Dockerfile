FROM mcr.microsoft.com/playwright:v1.49.0-noble
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev
RUN npx playwright install chromium
COPY server.js ./
ENV PORT=10000
CMD ["node", "server.js"]

