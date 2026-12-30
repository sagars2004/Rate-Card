const status = document.querySelector("#assistant-status");
const base = new URL("./", import.meta.url);

if (status) {
  try {
    const { boot } = await import("./runtime/index.js");
    const { engine, trace } = await boot("#agent-app", {
      originUrl: base.href,
      sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", base).href,
    });
    const defaultConsent = engine.onConsent;
    engine.onConsent = async info => {
      const answer = defaultConsent(info);
      const card = document.querySelector("#ns-msgs .ns-consent:last-child");
      const title = card?.querySelector(".ns-consent-title");
      const request = card?.querySelector(".ns-consent-req");
      if (request && info.requestText) request.textContent = `“${info.requestText}”`;
      if (title) {
        card.setAttribute("role", "group");
        card.setAttribute("aria-label", title.textContent);
        title.tabIndex = -1;
        if (document.activeElement === document.body || document.activeElement?.closest("#agent-app")) title.focus();
      }
      const decision = await answer;
      if (document.activeElement === document.body) document.querySelector("#ns-input")?.focus();
      return decision;
    };
    status.textContent = engine.byokKey || engine.publisherFundedLLM
      ? ""
      : "Connect your model provider in AI model settings to start.";
    document.dispatchEvent(new CustomEvent("rate-card:assistant-ready", { detail: trace }));
  } catch (error) {
    status.textContent = "The assistant could not load. You can still open the booking page.";
    console.error("Assistant startup failed", error);
  }
}
