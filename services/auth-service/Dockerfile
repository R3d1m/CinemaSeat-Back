FROM node:20-alpine
WORKDIR /app

# install shared lib + service deps together so file: dep resolves
COPY services/_shared /app/_shared
COPY services/auth-service/package.json /app/package.json
RUN npm install --omit=dev --no-audit --no-fund

COPY services/auth-service /app
RUN npm install --omit=dev --no-audit --no-fund

EXPOSE 4001
CMD ["sh", "-c", "node src/migrate.js && node src/index.js"]