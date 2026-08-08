FROM node:20-alpine
WORKDIR /app
COPY services/_shared /app/_shared
COPY services/payments-service/package.json /app/package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY services/payments-service /app
RUN npm install --omit=dev --no-audit --no-fund
EXPOSE 4005
CMD ["sh", "-c", "node src/migrate.js && node src/index.js"]