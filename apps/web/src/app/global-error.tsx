"use client";

import { popPreviousInAppUrl } from "@/lib/ui/nav-history";
import { SITE_COPY } from "@/config/site-copy";

export default function GlobalError({
  reset,
}: Readonly<{
  error: Error & { digest?: string };
  reset: () => void;
}>) {
  const { errors } = SITE_COPY;

  return (
    <html lang="zh-CN">
      <body style={{ margin: 0, backgroundColor: "#faf8f4", color: "#1a1916" }}>
        <main style={{ maxWidth: "44rem", margin: "0 auto", padding: "4rem 1.5rem" }}>
          <nav
            aria-label="页面位置"
            style={{ display: "flex", alignItems: "center", gap: "1rem", marginBottom: "1rem" }}
          >
            <button
              type="button"
              style={{ minHeight: "44px" }}
              onClick={() =>
                window.location.assign(
                  popPreviousInAppUrl(window.location.pathname + window.location.search) ?? "/home",
                )
              }
            >
              返回上一页
            </button>
            <a href="/home">{errors.notFoundHomeAction}</a>
          </nav>
          <h1 style={{ fontWeight: 400, fontSize: "1.56rem", margin: 0 }}>
            {errors.unexpectedErrorTitle}
          </h1>
          <p style={{ marginTop: "1rem", marginBottom: "2rem", color: "#3d3a34" }}>
            {errors.unexpectedErrorDescription}
          </p>
          <button
            type="button"
            onClick={() => reset()}
            style={{
              minHeight: "44px",
              padding: "0 1.25rem",
              border: "1px solid #1a1916",
              borderRadius: 0,
              background: "transparent",
              color: "#1a1916",
              cursor: "pointer",
            }}
          >
            {errors.retryAction}
          </button>
        </main>
      </body>
    </html>
  );
}
