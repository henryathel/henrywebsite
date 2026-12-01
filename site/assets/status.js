// Landing page: show the visitor as signed in. A separate file because the
// Content-Security-Policy forbids inline scripts. The verify function sets the
// signed_in cookie alongside the CloudFront signed cookies, which this page can't see
// (they are HttpOnly and scoped to /roles/). It grants nothing; it only changes the header.
(function () {
  if (!/(?:^|;\s*)signed_in=1(?:;|$)/.test(document.cookie)) return;
  document.querySelectorAll("[data-signed-out]").forEach(function (el) { el.hidden = true; });
  document.querySelectorAll("[data-signed-in]").forEach(function (el) { el.hidden = false; });
})();
