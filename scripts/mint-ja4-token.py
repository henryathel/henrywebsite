#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["boto3[crt]==1.44.17", "cryptography==50.0.2"]
# ///
"""Mint a long-lived token for calling the JA4 fingerprint service yourself.

Usage: AWS_PROFILE=henrywebsite scripts/mint-ja4-token.py [--days 365] [--sub henry]
                                                         [--out ~/.config/jaright/token]

Signs with the private key in SSM (created by scripts/create-ja4-token-key.sh) and writes
the token to a file readable only by you, rather than printing it. Then:

    curl -H "Authorization: Bearer $(cat ~/.config/jaright/token)" https://ja4check.dissemble.me/

The token can't be revoked on its own: until it expires, the only way to cancel it is to
rotate the key. Keep it to yourself, and keep --days modest.
"""

import argparse
import base64
import json
import os
import sys
import time
from pathlib import Path

import boto3
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key

PARAMETER = "/henrywebsite/ja4-token-signing-key"
REGION = "eu-north-1"
EXPECTED_ACCOUNT = "904527474147"
ISSUER = "henryashton.dev"
AUDIENCE = "ja4check"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def mint(key: Ed25519PrivateKey, sub: str, ttl_seconds: int, now: int) -> str:
    """A compact JWS (alg EdDSA) that the JA4 service accepts."""
    header = {"alg": "EdDSA", "typ": "JWT"}
    claims = {"iss": ISSUER, "aud": AUDIENCE, "sub": sub, "iat": now, "exp": now + ttl_seconds}
    signed = ".".join(
        b64url(json.dumps(part, separators=(",", ":")).encode()) for part in (header, claims)
    )
    return f"{signed}.{b64url(key.sign(signed.encode()))}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--days", type=int, default=365, help="lifetime (default 365)")
    parser.add_argument("--sub", default="henry", help="who the token is for (default henry)")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path.home() / ".config" / "jaright" / "token",
        help="file to write (default ~/.config/jaright/token)",
    )
    args = parser.parse_args()
    if not 0 < args.days <= 730:
        sys.exit("--days must be between 1 and 730")

    session = boto3.Session(region_name=REGION)
    account = session.client("sts").get_caller_identity()["Account"]
    if account != EXPECTED_ACCOUNT:
        sys.exit(f"Refusing: credentials are for account {account}, not {EXPECTED_ACCOUNT}.")

    pem = session.client("ssm").get_parameter(Name=PARAMETER, WithDecryption=True)
    key = load_pem_private_key(pem["Parameter"]["Value"].encode(), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        sys.exit(f"{PARAMETER} is not an Ed25519 key.")

    now = int(time.time())
    token = mint(key, args.sub, args.days * 86400, now)

    args.out.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(token + "\n")
    os.chmod(args.out, 0o600)  # in case the file already existed with wider permissions
    expires = time.strftime("%Y-%m-%d", time.gmtime(now + args.days * 86400))
    print(f"Token for {args.sub!r}, valid until {expires}, written to {args.out}")


if __name__ == "__main__":
    main()
