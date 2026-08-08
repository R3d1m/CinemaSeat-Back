FROM node:20-alpine
WORKDIR /app
COPY services/_shared /app/_shared
COPY services/notification-service/package.json /app/package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY services/notification-service /app
RUN npm install --omit=dev --no-audit --no-fund
EXPOSE 4007
CMD ["node", "src/index.js"]