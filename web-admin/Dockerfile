# Build context is the repository root (.) because web-admin imports ../shared and ../pages assets.
FROM node:22-alpine AS builder

WORKDIR /build

COPY web-admin/package.json web-admin/package-lock.json ./web-admin/
RUN npm ci --prefix web-admin --no-audit --no-fund

COPY shared ./shared
COPY pages/brand.css ./pages/brand.css
COPY pages/media/stage-curtain.webp ./pages/media/stage-curtain.webp
COPY web-admin ./web-admin

ARG VITE_API_BASE=/api
ENV VITE_API_BASE=${VITE_API_BASE}

RUN npm --prefix web-admin run build

FROM nginx:1.27-alpine

COPY deploy/docker-nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /build/web-admin/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
