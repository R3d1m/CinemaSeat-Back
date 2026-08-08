FROM node:20-alpine
WORKDIR /app
COPY services/_shared /app/_shared
COPY services/seats-service/package.json /app/package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY services/seats-service /app
RUN npm install --omit=dev --no-audit --no-fund
EXPOSE 4003
CMD ["sh", "-c", "node src/migrate.js && node src/seed.js && node src/sweeper.js & node src/index.js"]