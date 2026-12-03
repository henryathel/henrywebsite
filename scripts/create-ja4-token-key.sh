#!/usr/bin/env bash
# Creates the Ed25519 key pair that signs tokens for the JA4 fingerprint service
# (ja4check.dissemble.me), which only answers requests carrying one (docs/decisions.md #30).
#
# The private key goes straight into SSM Parameter Store as a SecureString and is then
# deleted locally, so it never touches the repo, Terraform state or a Lambda environment.
# The public key, raw 32 bytes in base64url, is written to infra/keys/ to be committed:
# it goes in the JA4 service's `token_public_keys`, which can only check tokens, not mint them.
#
# Usage: AWS_PROFILE=henrywebsite scripts/create-ja4-token-key.sh [--rotate]
#
# --rotate replaces an existing key. For no downtime, add the new public key to the
# service's list next to the old one first, then rotate, then drop the old key.
set -euo pipefail

PARAMETER=/henrywebsite/ja4-token-signing-key
REGION=eu-north-1
EXPECTED_ACCOUNT=904527474147
PUBLIC_KEY="$(cd "$(dirname "$0")/.." && pwd)/infra/keys/ja4-token-public.txt"

rotate=false
[[ "${1:-}" == "--rotate" ]] && rotate=true

account=$(aws sts get-caller-identity --query Account --output text)
if [[ "$account" != "$EXPECTED_ACCOUNT" ]]; then
  echo "Refusing: credentials are for account $account, not $EXPECTED_ACCOUNT." >&2
  exit 1
fi

if [[ -e "$PUBLIC_KEY" && "$rotate" != true ]]; then
  echo "A key already exists ($PUBLIC_KEY). Use --rotate to replace it." >&2
  exit 1
fi

umask 077
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

openssl genpkey -algorithm ed25519 -out "$workdir/private.pem"

overwrite=()
[[ "$rotate" == true ]] && overwrite=(--overwrite)
aws ssm put-parameter \
  --region "$REGION" \
  --name "$PARAMETER" \
  --type SecureString \
  --description "Ed25519 key signing JA4 service tokens (scripts/create-ja4-token-key.sh)" \
  --value "file://$workdir/private.pem" \
  "${overwrite[@]}" >/dev/null

# An Ed25519 SubjectPublicKeyInfo ends with the raw 32-byte key.
umask 022
openssl pkey -in "$workdir/private.pem" -pubout -outform DER | tail -c 32 \
  | base64 | tr '+/' '-_' | tr -d '=\n' > "$PUBLIC_KEY"
echo >> "$PUBLIC_KEY"

echo "Private key stored in SSM as $PARAMETER (SecureString); local copy deleted."
echo "Public key written to ${PUBLIC_KEY#"$PWD/"}:"
echo "  $(cat "$PUBLIC_KEY")"
echo "Commit it, and add it to token_public_keys in ~/jaright/infra/main/terraform.tfvars."
