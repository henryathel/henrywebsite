import base64
import json
from typing import Any

import pytest
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric import ed25519

from auth import ja4_token
from tests.conftest import event

pytestmark = pytest.mark.usefixtures("aws")

EDGE = {
    "cloudfront-viewer-country": "GB",
    "cloudfront-viewer-city": "S%C3%A3o%20Paulo",
    "cloudfront-viewer-time-zone": "Europe/London",
    "cloudfront-viewer-asn": "5089",
    "cloudfront-viewer-isp": "Virgin Media",
    "cloudfront-viewer-ja4-fingerprint": "t13d1516h2_8daaf6152771_02713d6af862",
}


def call(**kwargs: Any) -> dict[str, Any]:
    return ja4_token.handler(event("POST", "/api/fingerprint/token", **kwargs), None)


def b64decode(part: str) -> bytes:
    return base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))


def test_issues_a_one_minute_token_signed_with_the_key(
    ja4_key: ed25519.Ed25519PrivateKey,
) -> None:
    response = call(headers=EDGE)

    assert response["statusCode"] == 200
    assert response["headers"]["Cache-Control"] == "no-store"
    body = json.loads(response["body"])
    header, payload, signature = body["token"].split(".")

    # Raises InvalidSignature if it wasn't signed by this key.
    ja4_key.public_key().verify(b64decode(signature), f"{header}.{payload}".encode())
    assert json.loads(b64decode(header)) == {"alg": "EdDSA", "typ": "JWT"}
    claims = json.loads(b64decode(payload))
    assert claims["iss"] == "henryashton.dev"
    assert claims["aud"] == "ja4check"
    assert claims["sub"] == "web"
    assert claims["exp"] - claims["iat"] == ja4_token.TOKEN_TTL_SECONDS
    assert body["expires_at"] == claims["exp"]


def test_a_different_key_does_not_verify() -> None:
    token = json.loads(call()["body"])["token"]
    header, payload, signature = token.split(".")
    other = ed25519.Ed25519PrivateKey.generate().public_key()
    with pytest.raises(InvalidSignature):
        other.verify(b64decode(signature), f"{header}.{payload}".encode())


def test_returns_what_cloudfront_knows_about_the_connection() -> None:
    edge = json.loads(call(headers=EDGE)["body"])["edge"]
    assert edge == {
        "country": "GB",
        "city": "São Paulo",
        "time_zone": "Europe/London",
        "asn": "5089",
        "isp": "Virgin Media",
        "ja4": "t13d1516h2_8daaf6152771_02713d6af862",
    }


def test_missing_edge_headers_are_null() -> None:
    edge = json.loads(call()["body"])["edge"]
    assert set(edge) == set(ja4_token.EDGE_HEADERS)
    assert all(value is None for value in edge.values())


def test_per_ip_limit() -> None:
    for _ in range(ja4_token.IP_LIMIT):
        assert call()["statusCode"] == 200
    response = call()
    assert response["statusCode"] == 429
    assert "token" not in response["body"]
    # Another address still gets one.
    assert call(viewer="203.0.113.9:4000")["statusCode"] == 200


def test_requests_that_bypass_cloudfront_are_refused() -> None:
    response = call(secret="guessed")
    assert response["statusCode"] == 403
    assert "token" not in response.get("body", "")
