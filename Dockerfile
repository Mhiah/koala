# The website and the return job, for the public test networks.
FROM node:22-slim
WORKDIR /koala/job
COPY job/package.json job/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY job/src ./src
COPY job/app ./app
COPY job/host.mjs ./
COPY web ../web
ENV NODE_ENV=production NODE_NO_WARNINGS=1
CMD ["node", "host.mjs"]
