FROM node:20-alpine AS base
WORKDIR /app

# Install OpenSSL for Prisma on Alpine
RUN apk add --no-cache openssl

COPY package*.json ./
RUN npm ci

COPY . .

# Generate Prisma Client
RUN npx prisma generate

# Ensure uploads directory exists
RUN mkdir -p /app/public/uploads

EXPOSE 4001

CMD ["sh", "-c", "npx prisma db push --skip-generate && node index.js"]
