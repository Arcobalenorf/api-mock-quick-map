// An external, parser-blocking script keeps the first paint in the user's theme under MV3 CSP.
(() => {
  const sync = () => {
    try {
      const appearance = document.documentElement.dataset;
      appearance.theme = localStorage.getItem("apiMock.theme") || "system";
      appearance.density = localStorage.getItem("apiMock.density") || "comfortable";
    } catch {
      // System colors and comfortable spacing are the CSS defaults.
    }
  };
  sync();
  window.addEventListener("storage", sync);
})();
