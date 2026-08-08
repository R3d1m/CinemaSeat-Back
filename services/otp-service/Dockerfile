FROM node:20-alpine
WORKDIR /app
COPY services/_shared /app/_shared
COPY services/otp-service/package.json /app/package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY services/otp-service /app
RUN npm install --omit=dev --no-audit --no-fund
EXPOSE 4004
CMD ["sh", "-c", "node src/migrate.js && node src/index.js"]