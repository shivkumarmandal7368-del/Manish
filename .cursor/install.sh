#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

corepack enable
pnpm install
pnpm --filter @workspace/api-server run build
python3 -m pip install --user -r artifacts/api-server/requirements.txt
