"""POST /api/fingerprint/token: a one-minute token for the JA4 fingerprint service.

The fingerprint page's script calls this, then calls the service directly with the token,
because the service must see the visitor's own TCP and TLS connection (docs/decisions.md
#30). The response also carries what CloudFront knows about the connection: the location
and network of the visitor's IP address, and CloudFront's own JA4 for comparison. Nothing
here is stored, apart from the hourly per-IP rate-limit counter.
"""

import base64
import json
import logging
import time
from functools import cache
from typing import TYPE_CHECKING, Any
from urllib.parse import unquote

import boto3
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key

from auth.config import required, settings
from auth.http import Event, Response, forbidden, from_cloudfront, header, json_response, viewer_ip
from auth.store import allow

# Type stubs are dev-only; they aren't in the Lambda package.
if TYPE_CHECKING:
    from mypy_boto3_ssm import SSMClient

logger = logging.getLogger(__name__)

ISSUER = "henryashton.dev"
AUDIENCE = "ja4check"
TOKEN_TTL_SECONDS = 60

HOUR = 3600
IP_LIMIT = 30  # tokens per address (or IPv6 /64) per hour; the page needs one per press

# What CloudFront adds about the viewer, by our field name. City and other location names
# are percent-encoded when they contain non-ASCII characters.
EDGE_HEADERS = {
    "country": "cloudfront-viewer-country",
    "city": "cloudfront-viewer-city",
    "time_zone": "cloudfront-viewer-time-zone",
    "asn": "cloudfront-viewer-asn",
    "isp": "cloudfront-viewer-isp",
    "ja4": "cloudfront-viewer-ja4-fingerprint",
}


@cache
def _ssm() -> "SSMClient":
    return boto3.client("ssm")


@cache
def _private_key() -> Ed25519PrivateKey:
    """Fetched once per container. The key never appears in Terraform state or env vars."""
    name = required(settings().ja4_token_key_parameter, "JA4_TOKEN_KEY_PARAMETER")
    pem = _ssm().get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"]
    key = load_pem_private_key(pem.encode(), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise TypeError("JA4 token key must be Ed25519")
    return key


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def mint(key: Ed25519PrivateKey, sub: str, now: int, ttl_seconds: int) -> str:
    """A compact JWS (alg EdDSA) that the JA4 service accepts."""
    header_part = {"alg": "EdDSA", "typ": "JWT"}
    claims = {"iss": ISSUER, "aud": AUDIENCE, "sub": sub, "iat": now, "exp": now + ttl_seconds}
    signed = ".".join(
        _b64url(json.dumps(part, separators=(",", ":")).encode()) for part in (header_part, claims)
    )
    return f"{signed}.{_b64url(key.sign(signed.encode()))}"


def edge_info(event: Event) -> dict[str, str | None]:
    info: dict[str, str | None] = {}
    for field, name in EDGE_HEADERS.items():
        value = header(event, name)
        info[field] = unquote(value) if value else None
    return info


def handler(event: Event, context: Any) -> Response:  # noqa: ANN401
    config = settings()
    if not from_cloudfront(event, config.origin_secret):
        logger.warning("request did not come through CloudFront")
        return forbidden()

    now = int(time.time())
    ip = viewer_ip(event)
    if not allow(f"ja4-token#{ip}", IP_LIMIT, HOUR, now):
        logger.warning("rate limited", extra={"ip": ip})
        return json_response(429, {"error": "too many requests"})

    token = mint(_private_key(), "web", now, TOKEN_TTL_SECONDS)
    return json_response(
        200,
        {"token": token, "expires_at": now + TOKEN_TTL_SECONDS, "edge": edge_info(event)},
    )
