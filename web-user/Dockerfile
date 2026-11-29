# Build context is the repository root (.) because web-user imports ../shared and ../pages assets.
FROM node:22-alpine AS builder

WORKDIR /build

COPY web-user/package.json web-user/package-lock.json ./web-user/
RUN npm ci --prefix web-user --no-audit --no-fund

COPY shared ./shared
COPY pages/brand.css ./pages/brand.css
COPY pages/media/stage-curtain.webp ./pages/media/stage-curtain.webp
COPY web-user ./web-user

ARG VITE_API_BASE=/api
ARG VITE_ADMIN_LOGIN_URL=
ENV VITE_API_BASE=${VITE_API_BASE} \
    VITE_ADMIN_LOGIN_URL=${VITE_ADMIN_LOGIN_URL}

RUN npm --prefix web-user run build

FROM nginx:1.27-alpine

COPY deploy/docker-nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /build/web-user/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
