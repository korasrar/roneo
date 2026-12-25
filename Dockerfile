FROM node:26-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
RUN mkdir /data && chown node:node /data
# Inside a container, 127.0.0.1 cannot be reached from the host: publish the port on the host's 127.0.0.1 only.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4848 RONEO_DATA=/data
USER node
EXPOSE 4848
VOLUME /data
CMD ["node", "server.js"]
