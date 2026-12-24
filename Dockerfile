FROM node:24-alpine
WORKDIR /app
COPY . .
# the offline copy's version follows the files that are really in the image
RUN node tools/build-sw.mjs
# (what was found out about a folder of books is kept there, see compose.yaml)
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=5s CMD wget -qO /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/index.mjs"]
