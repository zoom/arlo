# Single-host AWS EC2 deployment

For complete first-deployment, update, verification, and rollback commands, see
[Manual AWS CLI deployment](AWS_CLI_DEPLOYMENT.md).

For the scheduled AWS pull/build/deploy workflow, see
[`pipeline/README.md`](pipeline/README.md). The manual procedure remains
available for bootstrap and recovery.

This deployment runs the frontend, backend, and RTMS services on one x86 EC2
instance. CloudFront and the ALB remain the public application entrypoint. The
current `main` application runs in demo mode and does not use a database or
persist users, OAuth tokens, meetings, transcripts, or generated artifacts.

The EC2 instance uses an Elastic IP for outbound Zoom, OpenRouter, SSM, and ECR
access without a NAT Gateway. Its security group must allow ports 3000-3001
only from the ALB security group; do not permit public ingress or SSH. The ALB
continues to reach the instance over its private VPC address.

Install `arlo-journald.conf` as
`/etc/systemd/journald.conf.d/arlo-retention.conf` and restart
`systemd-journald`. This caps persistent system logs at 500 MB and 30 days.
Automated pipeline deployments enforce the same configuration.

## Required SSM parameters

All sensitive parameters are `SecureString` values encrypted with
`alias/arlo-prod`:

- `/arlo/prod/zoom-client-id`
- `/arlo/prod/zoom-client-secret`
- `/arlo/prod/zoom-webhook-secret-token`
- `/arlo/prod/session-secret`
- `/arlo/prod/token-encryption-key`
- `/arlo/prod/openrouter-api-key`

`token-encryption-key` must be 64 hexadecimal characters (`openssl rand -hex 32`).
The older 16-byte `/arlo/prod/redis-encryption-key` is no longer read: the
backend refuses it, and the startup script stops with a message that names the
parameter to create. The OpenRouter parameter is optional.

## Optional parameters (features)

Each of these is read at start when it exists, and the feature it belongs to is
off when it does not. No pipeline or Terraform change is needed to turn one on:
create the parameter and restart the service (`systemctl restart arlo`). The
startup log names each one it found, never its value. What each accepts is in
[`docs/reference/setup.md`](../../docs/reference/setup.md).

| Parameter | Type | Sets | For |
|---|---|---|---|
| `/arlo/prod/zoom-ai-services-key` | SecureString | `ZOOM_AI_SERVICES_KEY` | Notes and summaries written by Zoom AI Services |
| `/arlo/prod/zoom-mcp-enabled` | String, `true` | `ZOOM_MCP_ENABLED` | Notes as a Zoom Doc, questions about past meetings |
| `/arlo/prod/github-app-client-id` | String | `GITHUB_APP_CLIENT_ID` | "Connect GitHub" (needs all three GitHub parameters) |
| `/arlo/prod/github-app-client-secret` | SecureString | `GITHUB_APP_CLIENT_SECRET` | same |
| `/arlo/prod/github-default-repo` | String, `owner/name` | `GITHUB_DEFAULT_REPO` | same, and opening an issue |
| `/arlo/prod/web-search-enabled` | String, `true` | `WEB_SEARCH_ENABLED` | A general question answered after one web search (billed per search to the OpenRouter key) |
| `/arlo/prod/web-search-engine` | String | `WEB_SEARCH_ENGINE` | `exa` (default) or `parallel` |
| `/arlo/prod/chat-requests-enabled` | String, `false` | `CHAT_REQUESTS_ENABLED` | Only to turn requests written in the meeting chat off; they are on without it |
| `/arlo/prod/openrouter-models` | String | `OPENROUTER_MODELS` | The models this deployment allows, in fallback order; a paid model needs `openrouter-api-key` |
| `/arlo/prod/default-model`, `fallback-model`, `agent-model`, `notes-model` | String | `DEFAULT_MODEL`, `FALLBACK_MODEL`, `AGENT_MODEL`, `NOTES_MODEL` | Which of those models does which job |

A model parameter wins over the value the pipeline wrote to `images.env`. The
instance role must be allowed to read these names; a parameter it may not read
looks like one that does not exist, and the startup log then lacks its line.

The Marketplace app must list what a feature needs (scopes, domain allowlist,
SDK capabilities): see "Zoom Marketplace Setup" in `docs/reference/setup.md`.

## Host files

Install these files with root ownership:

- `docker-compose.yml` -> `/opt/arlo/docker-compose.yml`
- `start.sh` -> `/opt/arlo/start.sh` with mode `0750`
- `arlo.service` -> `/etc/systemd/system/arlo.service`

Create `/etc/arlo/images.env` with mode `0600` containing immutable ECR image
references. The model variables are optional runtime settings; a parameter of
the same name in Parameter Store wins over them (above):

```dotenv
FRONTEND_IMAGE=ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/arlo-frontend:TAG
BACKEND_IMAGE=ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/arlo-backend:TAG
RTMS_IMAGE=ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/arlo-rtms:TAG
AWS_REGION=us-east-1
PARAMETER_PREFIX=/arlo/prod
PUBLIC_URL=https://your-public-domain.example
OPENROUTER_MODELS=nex-agi/nex-n2.5-mini:free,nvidia/nemotron-3.5-lightning:free,google/gemma-4-31b-it:free,thinkingmachines/inkling:free,poolside/laguna-s-2.1:free,liquid/lfm-2.5-2.6b:free
DEFAULT_MODEL=nex-agi/nex-n2.5-mini:free
FALLBACK_MODEL=nvidia/nemotron-3.5-lightning:free
```

Then run `systemctl daemon-reload` and `systemctl enable --now arlo`.

Restarting the backend clears its in-memory users, OAuth tokens and every
running meeting's transcript and notes. A signed-in user's session is rebuilt
from an encrypted cookie on their next request, so they do not have to authorize
again; a GitHub connection has to be made again. Deploy when no meeting runs.
