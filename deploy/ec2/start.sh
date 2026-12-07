#!/usr/bin/env bash

set -euo pipefail

AWS_REGION="${AWS_REGION:-us-east-1}"
PARAMETER_PREFIX="${PARAMETER_PREFIX:-/arlo/prod}"
COMPOSE_FILE="${COMPOSE_FILE:-/opt/arlo/docker-compose.yml}"

read_parameter() {
  aws ssm get-parameter \
    --region "$AWS_REGION" \
    --name "$1" \
    --with-decryption \
    --query 'Parameter.Value' \
    --output text
}

read_optional_parameter() {
  aws ssm get-parameter \
    --region "$AWS_REGION" \
    --name "$1" \
    --with-decryption \
    --query 'Parameter.Value' \
    --output text 2>/dev/null || true
}

# Keep decrypted values in this process environment; do not write a plaintext env file.
export ZOOM_CLIENT_ID="$(read_parameter "${PARAMETER_PREFIX}/zoom-client-id")"
export ZOOM_CLIENT_SECRET="$(read_parameter "${PARAMETER_PREFIX}/zoom-client-secret")"
export ZOOM_WEBHOOK_TOKEN="$(read_parameter "${PARAMETER_PREFIX}/zoom-webhook-secret-token")"
export SESSION_SECRET="$(read_parameter "${PARAMETER_PREFIX}/session-secret")"
TOKEN_ENCRYPTION_KEY="$(read_optional_parameter "${PARAMETER_PREFIX}/token-encryption-key")"
# This build takes a 32-byte key only. The older 16-byte value in
# ${PARAMETER_PREFIX}/redis-encryption-key is not read any more: the backend
# refuses it. Nothing was encrypted with it that outlives a restart.
if [[ ! "$TOKEN_ENCRYPTION_KEY" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "${PARAMETER_PREFIX}/token-encryption-key is missing or is not 64 hexadecimal characters." >&2
  echo "Create it as a SecureString (openssl rand -hex 32) and start the service again." >&2
  exit 1
fi
export TOKEN_ENCRYPTION_KEY
export OPENROUTER_API_KEY="$(read_optional_parameter "${PARAMETER_PREFIX}/openrouter-api-key")"

# Optional settings, each read from Parameter Store under the same prefix. A
# parameter that exists wins over the value from /etc/arlo/images.env; one that
# does not exist leaves the variable as it was, or unset, and the feature it
# belongs to stays off. Values are never printed.
optional_setting() {
  local value
  value="$(read_optional_parameter "${PARAMETER_PREFIX}/$2")"
  if [[ -n "$value" && "$value" != "None" ]]; then
    export "$1=$value"
    echo "Optional setting $1: set from Parameter Store"
  fi
}

# Secrets (SecureString)
optional_setting ZOOM_AI_SERVICES_KEY zoom-ai-services-key
optional_setting GITHUB_APP_CLIENT_SECRET github-app-client-secret
# Plain settings (String)
optional_setting GITHUB_APP_CLIENT_ID github-app-client-id
optional_setting GITHUB_DEFAULT_REPO github-default-repo
optional_setting ZOOM_MCP_ENABLED zoom-mcp-enabled
optional_setting WEB_SEARCH_ENABLED web-search-enabled
optional_setting WEB_SEARCH_ENGINE web-search-engine
optional_setting CHAT_REQUESTS_ENABLED chat-requests-enabled
optional_setting OPENROUTER_MODELS openrouter-models
optional_setting DEFAULT_MODEL default-model
optional_setting FALLBACK_MODEL fallback-model
optional_setting AGENT_MODEL agent-model
optional_setting NOTES_MODEL notes-model

export PUBLIC_URL="${PUBLIC_URL:?PUBLIC_URL is required}"
# The backend's own defaults (docs/reference/setup.md), used when neither
# images.env nor Parameter Store names any.
export OPENROUTER_MODELS="${OPENROUTER_MODELS:-nvidia/nemotron-3-ultra-550b-a55b:free,nvidia/nemotron-3.5-lightning:free,google/gemma-4-31b-it:free}"
export DEFAULT_MODEL="${DEFAULT_MODEL:-nvidia/nemotron-3-ultra-550b-a55b:free}"
export FALLBACK_MODEL="${FALLBACK_MODEL:-nvidia/nemotron-3.5-lightning:free}"

export FRONTEND_IMAGE="${FRONTEND_IMAGE:?FRONTEND_IMAGE is required}"
export BACKEND_IMAGE="${BACKEND_IMAGE:?BACKEND_IMAGE is required}"
export RTMS_IMAGE="${RTMS_IMAGE:?RTMS_IMAGE is required}"

docker_config="$(mktemp -d)"
trap 'rm -rf "$docker_config"' EXIT
export DOCKER_CONFIG="$docker_config"

aws ecr get-login-password --region "$AWS_REGION" |
  docker login --username AWS --password-stdin "${FRONTEND_IMAGE%%/*}" >/dev/null

docker compose -f "$COMPOSE_FILE" pull
rm -rf "$docker_config"
trap - EXIT
unset DOCKER_CONFIG

exec docker compose -f "$COMPOSE_FILE" up --pull never --remove-orphans
