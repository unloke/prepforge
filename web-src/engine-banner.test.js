import { describe, it, expect } from "vitest";

import { engineUnavailableBanner, engineBannerHtml } from "./engine-banner.js";

describe("engineUnavailableBanner", () => {
  it("hides the banner when the browser engine is available", () => {
    const model = engineUnavailableBanner({ available: true, isolated: true });
    expect(model.visible).toBe(false);
    expect(model.title).toBe("");
    expect(String(engineBannerHtml(model))).toBe("");
  });

  it("names the fix in one line", () => {
    const model = engineUnavailableBanner({ available: false, isolated: false });
    expect(model).toEqual({ visible: true, title: "Engine unavailable", why: "", action: "Open in Chrome or Edge" });
    expect(String(engineBannerHtml(model))).not.toContain("engine-banner-why");
    // A failed start names its own fix.
    expect(engineUnavailableBanner({ available: false, isolated: true }).action).toMatch(/Reload/);
  });

  it("passes through an explicit provider reason", () => {
    const model = engineUnavailableBanner({
      available: false,
      isolated: false,
      reason: "wasm blocked by CSP",
    });
    expect(model.why).toBe("wasm blocked by CSP");
  });

  it("escapes provider text when rendering without an injected escaper", () => {
    const reason = '<img src=x onerror="alert(1)">';
    const markup = engineBannerHtml(engineUnavailableBanner({ available: false, reason }));
    expect(String(markup)).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(String(markup)).not.toContain(reason);
  });
});
