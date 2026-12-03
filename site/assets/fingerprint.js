// The fingerprint page (/fingerprint). Nothing runs until the visitor presses the button.
//  1. POST /api/fingerprint/token: a one-minute token for the JA4 service, plus what
//     CloudFront knows about the connection (location and network of the IP, its JA4).
//  2. GET the JA4 service directly: it must see this browser's own TCP and TLS connection,
//     so nothing can sit in between (docs/decisions.md #30).
//  3. Read what the browser reveals about itself, then compare the two views.
// Everything is shown, nothing is sent anywhere else. Values are set as text, never HTML.
(function () {
  "use strict";

  var SERVICE = "https://ja4check.dissemble.me/";

  var button = document.getElementById("run");
  var status = document.getElementById("status");
  if (!button) return;

  button.addEventListener("click", function () {
    button.disabled = true;
    status.textContent = "Looking…";
    run()
      .catch(function () {
        status.textContent = "Something went wrong. Please try again.";
      })
      .then(function () {
        button.disabled = false;
      });
  });

  async function run() {
    var browser = await collectBrowser();
    var server = await fetchFingerprints();
    render(server, browser);
    status.textContent = server.error || "";
    document.getElementById("results").hidden = false;
  }

  // --- The server side: token endpoint, then the JA4 service --------------------------

  async function fetchFingerprints() {
    var tokenResponse = await fetch("/api/fingerprint/token", { method: "POST", cache: "no-store" });
    if (tokenResponse.status === 429) {
      return { error: "Too many tries from your address. Please come back in an hour." };
    }
    if (!tokenResponse.ok) return { error: "The site couldn't start the check." };
    var start = await tokenResponse.json();

    try {
      var response = await fetch(SERVICE + "?token=" + encodeURIComponent(start.token), {
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error(String(response.status));
      return { edge: start.edge, fp: await response.json() };
    } catch (e) {
      return { edge: start.edge, error: "The fingerprint service didn't answer, so only part of the picture is shown." };
    }
  }

  // --- The browser side ---------------------------------------------------------------

  async function collectBrowser() {
    var nav = navigator;
    var hints = null;
    if (nav.userAgentData && nav.userAgentData.getHighEntropyValues) {
      try {
        hints = await nav.userAgentData.getHighEntropyValues(["platform", "platformVersion", "architecture", "bitness", "model"]);
      } catch (e) { hints = null; }
    }
    var canvasA = await canvasHash();
    var canvasB = await canvasHash();
    return {
      userAgent: nav.userAgent,
      hints: hints,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      languages: (nav.languages || [nav.language]).join(", "),
      screen: screen.width + " × " + screen.height + " at " + window.devicePixelRatio + "× pixel ratio, " + screen.colorDepth + "-bit colour",
      cores: nav.hardwareConcurrency,
      memory: nav.deviceMemory,
      touchPoints: nav.maxTouchPoints,
      webdriver: nav.webdriver === true,
      gpc: nav.globalPrivacyControl === true,
      gpu: webglRenderer(),
      canvas: canvasA,
      canvasNoisy: canvasA !== null && canvasA !== canvasB,
      fonts: installedFonts(),
    };
  }

  function webglRenderer() {
    try {
      var gl = document.createElement("canvas").getContext("webgl");
      if (!gl) return null;
      var info = gl.getExtension("WEBGL_debug_renderer_info");
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    } catch (e) { return null; }
  }

  // Text, emoji and blending render slightly differently on each combination of GPU,
  // drivers, fonts and anti-aliasing. Hashing the pixels gives a stable identifier.
  async function canvasHash() {
    try {
      var canvas = document.createElement("canvas");
      canvas.width = 280;
      canvas.height = 60;
      var ctx = canvas.getContext("2d");
      ctx.textBaseline = "top";
      ctx.font = "16px Arial";
      ctx.fillStyle = "#f60";
      ctx.fillRect(100, 1, 62, 20);
      ctx.fillStyle = "#069";
      ctx.fillText("Not achievements 😀 ∑ ✓", 2, 15);
      ctx.fillStyle = "rgba(102, 204, 0, 0.7)";
      ctx.fillText("Not achievements 😀 ∑ ✓", 4, 17);
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = "rgb(255, 0, 255)";
      ctx.beginPath();
      ctx.arc(50, 30, 30, 0, Math.PI * 2);
      ctx.fill();
      return await sha256(canvas.toDataURL());
    } catch (e) { return null; }
  }

  async function sha256(text) {
    var digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest)).slice(0, 8).map(function (b) {
      return b.toString(16).padStart(2, "0");
    }).join("");
  }

  // A font is installed if text in it measures differently from the generic fallback.
  var FONTS = [
    "Arial", "Helvetica Neue", "Segoe UI", "Calibri", "Cambria", "Consolas", "Tahoma",
    "Menlo", "Monaco", "Avenir", "Roboto", "Ubuntu", "DejaVu Sans", "Liberation Sans",
    "Noto Sans", "Cantarell", "Fira Sans", "Source Code Pro",
  ];

  function installedFonts() {
    var ctx = document.createElement("canvas").getContext("2d");
    var sample = "mmmmmmmmmmlli1WQ@#";
    var bases = ["monospace", "serif", "sans-serif"];
    var widths = bases.map(function (base) {
      ctx.font = "72px " + base;
      return ctx.measureText(sample).width;
    });
    return FONTS.filter(function (font) {
      return bases.some(function (base, i) {
        ctx.font = '72px "' + font + '", ' + base;
        return ctx.measureText(sample).width !== widths[i];
      });
    });
  }

  // --- Inferences ---------------------------------------------------------------------

  // The order of TCP options in the opening SYN is set by the operating system's network
  // stack, not the browser, so it survives a changed user agent.
  function osFromTcp(ja4t) {
    var options = (ja4t || "").split("_")[1] || "";
    if (options.indexOf("2-4-8-1-3") === 0) return { family: "linux", name: "Linux (or Android, ChromeOS)" };
    if (options.indexOf("2-1-3-1-1-4") === 0) return { family: "windows", name: "Windows" };
    if (options.indexOf("2-1-3-1-1-8-4") === 0) return { family: "apple", name: "macOS or iOS" };
    return null;
  }

  function osFromBrowser(b) {
    var platform = (b.hints && b.hints.platform) || "";
    var ua = b.userAgent;
    if (/Windows/i.test(platform) || /Windows NT/.test(ua)) return { family: "windows", name: "Windows" };
    if (/iPhone|iPad|iPod/.test(ua)) return { family: "apple", name: "iOS" };
    if (/macOS/i.test(platform) || /Mac OS X/.test(ua)) return { family: "apple", name: "macOS" };
    if (/Android/i.test(platform) || /Android/.test(ua)) return { family: "linux", name: "Android" };
    if (/Chrome OS|ChromeOS/i.test(platform) || /CrOS/.test(ua)) return { family: "linux", name: "ChromeOS" };
    if (/Linux/i.test(platform) || /Linux/.test(ua)) return { family: "linux", name: "Linux" };
    return null;
  }

  function utcOffset(timeZone) {
    try {
      var part = new Intl.DateTimeFormat("en-GB", { timeZone: timeZone, timeZoneName: "longOffset" })
        .formatToParts(new Date())
        .find(function (p) { return p.type === "timeZoneName"; });
      return part ? part.value : null;
    } catch (e) { return null; }
  }

  function infer(server, b) {
    var out = [];
    var fp = server.fp || {};
    var edge = server.edge || {};

    var tcpOs = osFromTcp(fp.ja4t);
    var claimedOs = osFromBrowser(b);
    if (tcpOs && claimedOs) {
      if (tcpOs.family === claimedOs.family) {
        out.push("Your TCP connection was opened by " + tcpOs.name + ", which matches the " + claimedOs.name + " your browser reports.");
      } else {
        out.push("Your browser says " + claimedOs.name + ", but the TCP connection was opened by " + tcpOs.name +
          ". Something between you and me rebuilt the connection, such as a proxy, a privacy relay (iCloud Private Relay does this) or a corporate gateway, or the browser is disguising itself.");
      }
    } else if (tcpOs) {
      out.push("Your TCP connection was opened by " + tcpOs.name + ".");
    }

    var mss = Number(((fp.ja4t || "").split("_")[2]) || 0);
    if (mss) {
      var ipv6 = (fp.ip || "").indexOf(":") !== -1;
      var usual = ipv6 ? 1440 : 1460;
      if (mss < usual) {
        out.push("Your packets carry " + (usual - mss) + " bytes less than a plain connection's (maximum segment size " + mss +
          " rather than " + usual + "). That usually means a VPN or other tunnel, PPPoE broadband, or a mobile network adds its own wrapping.");
      } else if (mss === usual) {
        out.push("Your packets are full-size (maximum segment size " + mss + "): nothing on your side, such as a VPN, seems to add its own wrapping.");
      }
    }

    if (edge.time_zone && b.timeZone) {
      var a = utcOffset(edge.time_zone);
      var c = utcOffset(b.timeZone);
      if (a && c && a !== c) {
        out.push("Your browser's clock is set to " + b.timeZone + ", but your IP address is in " + edge.time_zone +
          ". You're probably using a VPN or proxy, or travelling.");
      } else if (a && c) {
        out.push("Your browser's time zone (" + b.timeZone + ") matches where your IP address is (" +
          [edge.city, edge.country].filter(Boolean).join(", ") + ").");
      }
    }

    if (fp.ja4 && edge.ja4) {
      out.push(fp.ja4 === edge.ja4
        ? "CloudFront and my own JA4 service computed the same TLS fingerprint independently, so it's stable: the same browser gives the same JA4 everywhere."
        : "CloudFront and my JA4 service saw different TLS fingerprints, so the two connections were set up by different software.");
    }

    if (b.gpu && /Apple M\d/.test(b.gpu)) out.push("Your graphics chip is Apple silicon (" + b.gpu.match(/Apple M\d[^,)]*/)[0] + ").");
    if (b.canvasNoisy) out.push("Your browser adds random noise to canvas reads, a defence against fingerprinting (Brave, Firefox's resistFingerprinting and Safari's advanced protection do this).");
    if (b.webdriver || /HeadlessChrome/.test(b.userAgent)) out.push("Your browser reports that it's being driven by automation software.");
    if (b.gpc) out.push("Your browser sends Global Privacy Control, asking sites not to sell or share your data.");

    if (!out.length) out.push("Not much could be inferred this time.");
    return out;
  }

  // --- Display ------------------------------------------------------------------------

  function describeJa4(ja4) {
    var a = (ja4 || "").split("_")[0];
    var m = /^([tqd])(\d\d|s[123]|00)([di])(\d\d)(\d\d)(..)$/.exec(a);
    if (!m) return ja4;
    var versions = { 13: "TLS 1.3", 12: "TLS 1.2", 11: "TLS 1.1", 10: "TLS 1.0" };
    return ja4 + " (" + [
      m[1] === "q" ? "QUIC" : "TCP",
      versions[m[2]] || m[2],
      m[3] === "d" ? "by domain name" : "by IP address",
      Number(m[4]) + " cipher suites",
      Number(m[5]) + " extensions",
      "ALPN " + m[6],
    ].join(", ") + ")";
  }

  function describeJa4t(ja4t) {
    var p = (ja4t || "").split("_");
    if (p.length !== 4) return ja4t;
    return ja4t + " (window " + p[0] + ", options " + p[1] + ", maximum segment " + p[2] + ", window scale " + p[3] + ")";
  }

  function fill(id, rows) {
    var list = document.getElementById(id);
    list.replaceChildren();
    rows.forEach(function (row) {
      if (row[1] === null || row[1] === undefined || row[1] === "") return;
      var dt = document.createElement("dt");
      dt.textContent = row[0];
      var dd = document.createElement("dd");
      dd.textContent = String(row[1]);
      list.append(dt, dd);
    });
  }

  function render(server, b) {
    var fp = server.fp || {};
    var edge = server.edge || {};
    var where = [edge.city, edge.country].filter(Boolean).join(", ");
    var network = [edge.isp, edge.asn ? "AS" + edge.asn : null].filter(Boolean).join(", ");

    var ul = document.getElementById("inferences");
    ul.replaceChildren();
    infer(server, b).forEach(function (text) {
      var li = document.createElement("li");
      li.textContent = text;
      ul.append(li);
    });

    fill("connection", [
      ["IP address", fp.ip],
      ["Location of IP", where],
      ["IP's time zone", edge.time_zone],
      ["Network", network],
      ["Protocol", [fp.http_version, fp.tls_version].filter(Boolean).join(" over ")],
      ["JA4 (TLS)", describeJa4(fp.ja4 || edge.ja4)],
      ["JA4 raw", fp.ja4_r],
      ["JA4T (TCP)", describeJa4t(fp.ja4t)],
      ["JA4H (HTTP)", fp.ja4h],
    ]);

    var h = b.hints || {};
    fill("browser", [
      ["User agent", b.userAgent],
      ["Platform", [h.platform, h.platformVersion, h.architecture, h.bitness ? h.bitness + "-bit" : null, h.model].filter(Boolean).join(" ")],
      ["Time zone", b.timeZone],
      ["Languages", b.languages],
      ["Screen", b.screen],
      ["CPU cores", b.cores],
      ["Memory", b.memory ? "at least " + b.memory + " GB" : null],
      ["Touch points", b.touchPoints],
      ["Graphics", b.gpu],
      ["Canvas hash", b.canvas ? b.canvas + (b.canvasNoisy ? " (changes on every read)" : "") : null],
      ["Fonts found", b.fonts.length ? b.fonts.join(", ") : "none of the " + FONTS.length + " checked"],
    ]);
  }
})();
