/*
 * Browser support check. Loaded as a classic script before the app bundle and written in ES5 on
 * purpose: it must parse and run in old browsers that cannot load the app itself.
 *
 * 1. Checks for the features the converter needs and cannot polyfill. If any is missing, it shows
 *    a message in #root and sets `window.__epubtopdfUnsupported` so the app does not mount.
 * 2. If the app bundle never starts (e.g. a syntax error in an old engine), `main.tsx` never sets
 *    `window.__epubtopdfBooted`, and the same message is shown once the page has loaded.
 */
(function () {
  "use strict";

  // Running as the throwaway module-worker probe below: do nothing.
  if (typeof document === "undefined") {
    return;
  }

  var supportsModuleWorkers = function () {
    if (typeof Worker === "undefined") {
      return false;
    }
    var supported = false;
    try {
      // The browser reads `type` only if it understands module workers. The getter returns
      // undefined, so this starts a classic worker that is terminated straight away.
      var worker = new Worker(document.currentScript.src, {
        get type() {
          supported = true;
          return undefined;
        },
      });
      worker.terminate();
    } catch (error) {
      return false;
    }
    return supported;
  };

  var supportsOffscreenCanvas = function () {
    try {
      return (
        typeof OffscreenCanvas === "function" &&
        typeof OffscreenCanvas.prototype.convertToBlob === "function" &&
        new OffscreenCanvas(1, 1).getContext("2d") !== null
      );
    } catch (error) {
      return false;
    }
  };

  var checks = [
    ["Module web workers", supportsModuleWorkers],
    ["OffscreenCanvas with 2D drawing", supportsOffscreenCanvas],
    [
      "createImageBitmap",
      function () {
        return typeof createImageBitmap === "function";
      },
    ],
    [
      "crypto.randomUUID",
      function () {
        return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function";
      },
    ],
    [
      "Modern JavaScript (Array.prototype.toSorted, findLast, Object.hasOwn)",
      function () {
        return (
          typeof Array.prototype.toSorted === "function" &&
          typeof Array.prototype.findLast === "function" &&
          typeof Object.hasOwn === "function"
        );
      },
    ],
  ];

  var missing = [];
  for (var i = 0; i < checks.length; i++) {
    if (!checks[i][1]()) {
      missing.push(checks[i][0]);
    }
  }

  var element = function (tag, style, text) {
    var node = document.createElement(tag);
    node.setAttribute("style", style);
    if (text) {
      node.appendChild(document.createTextNode(text));
    }
    return node;
  };

  var showMessage = function (details) {
    var root = document.getElementById("root") || document.body;
    // Follow the system light/dark setting across the whole page, not just the card.
    document.documentElement.style.colorScheme = "light dark";
    document.body.style.background = "Canvas";
    while (root.firstChild) {
      root.removeChild(root.firstChild);
    }

    var box = element(
      "div",
      "max-width:34rem;margin:15vh auto 0;padding:2rem;" +
        "font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;" +
        "border:1px solid GrayText;border-radius:12px;background:Canvas;color:CanvasText;",
    );
    box.appendChild(
      element(
        "h1",
        "margin:0 0 .75rem;font-size:1.35rem;",
        "Your browser can't run this converter",
      ),
    );
    box.appendChild(
      element(
        "p",
        "margin:0 0 .75rem;",
        "It converts books entirely on your device, which needs some features your browser " +
          "doesn't have yet. Please update to a recent version of Chrome, Edge or Firefox, or " +
          "Safari 16.4 or later (on iPhone and iPad, update iOS to 16.4 or later).",
      ),
    );
    if (details.length > 0) {
      box.appendChild(element("p", "margin:0 0 .25rem;font-size:.9rem;", "Missing:"));
      var list = element("ul", "margin:0;padding-left:1.25rem;font-size:.9rem;");
      for (var j = 0; j < details.length; j++) {
        list.appendChild(element("li", "", details[j]));
      }
      box.appendChild(list);
    }
    root.appendChild(box);
  };

  if (missing.length > 0) {
    window.__epubtopdfUnsupported = true;
    showMessage(missing);
    return;
  }

  // Module scripts always run before the load event, so by now the app has started if it can.
  window.addEventListener("load", function () {
    if (!window.__epubtopdfBooted) {
      showMessage([]);
    }
  });
})();
