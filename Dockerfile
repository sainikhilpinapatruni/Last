FROM node:20-alpine

WORKDIR /app

COPY package.json ./package.json
RUN npm install --omit=dev

COPY server/multiplayer-server.js ./server/multiplayer-server.js
COPY index.html ./index.html
COPY styles ./styles
COPY src ./src
COPY vendor ./vendor
COPY assets ./assets

ENV PORT=8080
EXPOSE 8080

CMD ["npm", "start"]
