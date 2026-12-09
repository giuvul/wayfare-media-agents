# Front end: build statica servita da nginx, che inoltra /api al back end (una sola origine, niente CORS).
# Build dalla radice del repository: docker build -f frontend/Dockerfile .
FROM node:24.22.3-trixie-slim AS build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json frontend/.npmrc ./
RUN npm ci
COPY frontend/index.html frontend/vite.config.js ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN npm run build
# indirizzo del back end e DNS con cui risolverlo (Railway: backend.railway.internal:3001 e [fd12::10])
ARG BACKEND_UPSTREAM=backend:3001
ARG NGINX_RESOLVER=127.0.0.11
COPY frontend/docker/nginx.conf /tmp/nginx.conf
RUN sed -i -e "s|__BACKEND_UPSTREAM__|${BACKEND_UPSTREAM}|" -e "s|__NGINX_RESOLVER__|${NGINX_RESOLVER}|" /tmp/nginx.conf

# nginx senza privilegi di root (porta 8080)
FROM nginxinc/nginx-unprivileged:1.30.6-alpine-slim
COPY --from=build /tmp/nginx.conf /etc/nginx/conf.d/default.conf
COPY frontend/docker/security-headers.inc /etc/nginx/conf.d/security-headers.inc
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 8080
