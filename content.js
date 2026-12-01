function unwrapRedirectUrl(rawHref) {
  let current;
  try {
    current = new URL(rawHref);
  } catch {
    return null;
  }

  // Unwrap Google redirects (google.com/url?q=...) and Facebook/Messenger redirects (l.messenger.com/l.php?u=... or l.facebook.com/l.php?u=...)
  for (let i = 0; i < 3; i++) {
    const host = current.hostname.toLowerCase();
    const isGoogleRedirect = host.includes("google.") && current.pathname === "/url";
    const isMetaRedirect =
      (host.includes("messenger.com") || host.includes("facebook.com")) &&
      current.pathname.includes("/l.php");

    if (!isGoogleRedirect && !isMetaRedirect) break;

    const realDest =
      current.searchParams.get("u") ||
      current.searchParams.get("q") ||
      current.searchParams.get("url");

    if (!realDest) break;
    try {
      current = new URL(realDest);
    } catch {
      break;
    }
  }

  return current;
}

document.addEventListener(
  "click",
  (e) => {
    const link = e.target.closest("a");
    if (!link || !link.href) return;
    if (link.href.startsWith("javascript:") || link.href.startsWith("#")) return;

    const targetUrl = unwrapRedirectUrl(link.href);
    if (!targetUrl) return;

    // Skip internal navigation on the exact same site (after unwrapping Messenger/Google redirects)
    if (targetUrl.hostname === window.location.hostname) return;

    const finalHref = targetUrl.href;

    // Pause navigation while checking
    e.preventDefault();
    e.stopImmediatePropagation();

    showBunnyModal(finalHref, "Checking link safety... 🐰");

    chrome.runtime.sendMessage({ action: "CHECK_LINK", url: finalHref }, (response) => {
      if (chrome.runtime.lastError || !response || !response.ok) {
        updateBunnyModal(
          finalHref,
          "Could not reach Scam Shield server (check if node ma5.js is running). Open anyway?",
          "caution",
          "?"
        );
        return;
      }

      const { safetyVerdict, trustScore, shortSummary } = response.data;

      // If the link is clearly SAFE, show a quick green confirmation and open it automatically!
      if (safetyVerdict === "safe" && Number(trustScore) >= 80) {
        updateBunnyModal(finalHref, shortSummary, "safe", trustScore, true);
        setTimeout(() => {
          const box = document.getElementById("bunny-shield-popup");
          if (box) box.remove();
          window.open(finalHref, "_blank", "noopener");
        }, 900);
        return;
      }

      // Otherwise, keep it blocked and show the full warning card!
      updateBunnyModal(finalHref, shortSummary, safetyVerdict, trustScore, false);
    });
  },
  true
);

function showBunnyModal(url, text) {
  let box = document.getElementById("bunny-shield-popup");
  if (!box) {
    box = document.createElement("div");
    box.id = "bunny-shield-popup";
    box.style.cssText = `
      position: fixed !important;
      bottom: 24px !important;
      right: 24px !important;
      z-index: 2147483647 !important;
      width: 350px !important;
      max-width: calc(100vw - 32px) !important;
      padding: 18px !important;
      border-radius: 22px !important;
      background: linear-gradient(135deg, #e0f2fe 0%, #fce7f3 100%) !important;
      border: 2px solid #f472b6 !important;
      box-shadow: 0 18px 40px rgba(15, 23, 42, 0.28) !important;
      font-family: system-ui, -apple-system, sans-serif !important;
      color: #1e293b !important;
      text-align: left !important;
      direction: ltr !important;
      display: block !important;
      opacity: 1 !important;
      visibility: visible !important;
    `;
    (document.body || document.documentElement).appendChild(box);
  }
  box.innerHTML = `
    <div style="font-weight:800; font-size:14px; color:#0f172a; margin-bottom:6px;">
      🐰 Scam &amp; Brand Shield
    </div>
    <div style="font-size:13px; color:#334155; word-break:break-all; margin-bottom:6px;">
      ${escapeHtml(url)}
    </div>
    <div style="font-size:13px; font-weight:600; color:#db2777;">${escapeHtml(text)}</div>
  `;
}

function updateBunnyModal(url, summary, verdict, score, autoOpening = false) {
  const box = document.getElementById("bunny-shield-popup");
  if (!box) return;

  const isDanger = verdict === "danger";
  const isSafe = verdict === "safe";
  const badgeColor = isDanger ? "#be123c" : isSafe ? "#047857" : "#b45309";
  const badgeBg = isDanger ? "#ffe4e6" : isSafe ? "#d1fae5" : "#fef3c7";

  box.innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px;">
      <span style="font-weight:800; font-size:13px; padding:4px 10px; border-radius:999px; background:${badgeBg}; color:${badgeColor};">
        🐰 ${escapeHtml(String(verdict).toUpperCase())} (${escapeHtml(String(score))}/100)
      </span>
    </div>
    <div style="font-size:11px; color:#64748b; word-break:break-all; margin-bottom:8px;">
      ${escapeHtml(url)}
    </div>
    <p style="font-size:13px; line-height:1.45; color:#1e293b; margin:0 0 12px 0;">
      ${escapeHtml(summary)}
    </p>
    ${
      autoOpening
        ? `<div style="font-size:12px; font-weight:700; color:#047857;">Opening safe link... ✨</div>`
        : `<div style="display:flex; gap:8px; justify-content:flex-end;">
            <button id="bunny-cancel" style="padding:7px 14px; border-radius:12px; border:none; background:#e2e8f0; color:#0f172a; cursor:pointer; font-weight:700; font-size:12px;">Block</button>
            <button id="bunny-proceed" style="padding:7px 14px; border-radius:12px; border:none; background:#ec4899; color:#ffffff; cursor:pointer; font-weight:700; font-size:12px;">Open Anyway</button>
          </div>`
    }
  `;

  if (!autoOpening) {
    document.getElementById("bunny-cancel").onclick = () => box.remove();
    document.getElementById("bunny-proceed").onclick = () => {
      box.remove();
      window.open(url, "_blank", "noopener");
    };
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}                    