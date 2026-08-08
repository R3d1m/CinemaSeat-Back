FROM node:20-alpine
WORKDIR /app
COPY services/_shared /app/_shared
COPY services/catalog-service/package.json /app/package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY services/catalog-service /app
RUN npm install --omit=dev --no-audit --no-fund
EXPOSE 4002
CMD ["sh", "-c", "node src/migrate.js && node src/seed.js && node src/index.js"]