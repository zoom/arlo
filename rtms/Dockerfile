# @zoom/rtms 1.2 on Linux needs Node 22.20+ or 24.5+ (a Node that bundles
# OpenSSL 3.5 or newer) and glibc 2.34+. With an older Node its join() throws.
# Using full node:22 instead of slim for libstdc++ compatibility with native modules.
FROM node:22

WORKDIR /app

# CA certificates for the RTMS TLS connection
RUN apt-get update && \
    apt-get install -y --no-install-recommends openssl ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Set CA certificate path for RTMS SDK
ENV ZM_RTMS_CA=/etc/ssl/certs/ca-certificates.crt

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy source code
COPY . .

# The RTMS C++ SDK writes rotating log files to ./logs (handshake lines with
# stream ids and the join signature), and prints an error for every line when
# it cannot. Arlo keeps nothing on disk: ./logs points at the container's
# memory filesystem, so the files are gone with the container and never reach
# a disk. Do not replace this with a real directory or a volume.
RUN ln -s /dev/shm /app/logs

# Expose port
EXPOSE 3002

# Start server
CMD ["npm", "start"]
