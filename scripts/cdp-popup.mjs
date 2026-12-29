export class ActionPopupController {
  constructor(browserSession, extensionOrigin) {
    this.browserSession = browserSession;
    this.popupUrl = `${extensionOrigin}/sidepanel.html`;
  }

  async open(triggerAction) {
    let target;
    let lastError;
    for (let attempt = 0; attempt < 3 && target === undefined; attempt += 1) {
      await triggerAction?.();
      try {
        target = await this.waitForPopupTarget(2_000);
      } catch (cause) {
        lastError = cause;
      }
    }
    if (target === undefined) throw lastError;
    const attached = await this.browserSession.send("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: false,
    });
    const popup = new CdpPopupView(this.browserSession, attached.sessionId, target.targetId);
    await popup.waitFor("document.readyState === 'complete'");
    // Native side panels can use the OS locale instead of Playwright's page locale.
    // Select the language used by the assertions in this isolated test profile.
    await popup.waitFor('document.querySelector(".language-picker select") !== null');
    if ((await popup.evaluate("document.documentElement.lang")) !== "zh-CN") {
      await popup.evaluate(`(() => {
        const picker = document.querySelector(".language-picker select");
        picker.value = "zh-CN";
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await popup.waitFor('document.documentElement.lang === "zh-CN"');
    }
    return popup;
  }

  async waitForPopupTarget(timeout = 5_000) {
    const deadline = Date.now() + timeout;
    let latest = [];
    while (Date.now() < deadline) {
      const result = await this.browserSession.send("Target.getTargets");
      latest = result.targetInfos;
      const candidates = result.targetInfos.filter((candidate) => candidate.url === this.popupUrl);
      // Chrome can retain a separate hidden Side Panel document for each Tab.
      // Inspect the visible view instead of accidentally driving an old panel.
      for (const target of candidates) {
        const attached = await this.browserSession.send("Target.attachToTarget", {
          targetId: target.targetId,
          flatten: false,
        });
        try {
          const visibility = await sendTargetCommand(
            this.browserSession,
            attached.sessionId,
            "Runtime.evaluate",
            {
              expression: 'document.visibilityState === "visible"',
              returnByValue: true,
            },
          );
          if (visibility.result?.value === true) return target;
        } finally {
          await this.browserSession
            .send("Target.detachFromTarget", { sessionId: attached.sessionId })
            .catch(() => undefined);
        }
      }
      await delay(50);
    }
    throw new Error(
      `Timed out waiting for the Chrome Side Panel target: ${JSON.stringify(
        latest.map(({ type, url, title }) => ({ type, url, title })),
      )}`,
    );
  }
}

async function sendTargetCommand(browserSession, sessionId, method, params) {
  const id = 1;
  return new Promise((resolve, reject) => {
    const handleMessage = (event) => {
      if (event.sessionId !== sessionId) return;
      const message = JSON.parse(event.message);
      if (message.id !== id) return;
      browserSession.off("Target.receivedMessageFromTarget", handleMessage);
      if (message.error !== undefined) {
        reject(new Error(message.error.message ?? JSON.stringify(message.error)));
      } else {
        resolve(message.result ?? {});
      }
    };
    browserSession.on("Target.receivedMessageFromTarget", handleMessage);
    browserSession
      .send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      })
      .catch((cause) => {
        browserSession.off("Target.receivedMessageFromTarget", handleMessage);
        reject(cause);
      });
  });
}

class CdpPopupView {
  constructor(browserSession, sessionId, targetId) {
    this.browserSession = browserSession;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.nextCommandId = 1;
    this.pending = new Map();
    this.handleMessage = (event) => {
      if (event.sessionId !== this.sessionId) return;
      const message = JSON.parse(event.message);
      if (typeof message.id !== "number") return;
      const pending = this.pending.get(message.id);
      if (pending === undefined) return;
      this.pending.delete(message.id);
      if (message.error !== undefined) {
        pending.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
      } else {
        pending.resolve(message.result ?? {});
      }
    };
    browserSession.on("Target.receivedMessageFromTarget", this.handleMessage);
  }

  async evaluate(expression) {
    const response = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (response.exceptionDetails !== undefined) {
      throw new Error(
        response.exceptionDetails.exception?.description ??
          response.exceptionDetails.text ??
          "Popup evaluation failed",
      );
    }
    return response.result?.value;
  }

  async waitFor(expression, timeout = 5_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.evaluate(`Boolean(${expression})`)) return;
      await delay(50);
    }
    throw new Error(`Timed out waiting for popup condition: ${expression}`);
  }

  async waitForText(text, timeout = 5_000) {
    await this.waitFor(`document.body?.innerText.includes(${JSON.stringify(text)})`, timeout);
  }

  async click(selector) {
    await this.waitFor(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      return element instanceof HTMLElement && !element.matches(":disabled");
    })()`);
    const clicked = await this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!(element instanceof HTMLElement)) return false;
      element.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`Popup element not found: ${selector}`);
  }

  async clickButtonByText(text) {
    const clicked = await this.evaluate(`(() => {
      const element = [...document.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === ${JSON.stringify(text)});
      if (!(element instanceof HTMLButtonElement)) return false;
      element.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`Popup button not found: ${text}`);
  }

  async clickInRow(rowSelector, rowText, buttonSelector) {
    const clicked = await this.evaluate(`(() => {
      const row = [...document.querySelectorAll(${JSON.stringify(rowSelector)})]
        .find((candidate) => candidate.textContent?.includes(${JSON.stringify(rowText)}));
      const button = row?.querySelector(${JSON.stringify(buttonSelector)});
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    })()`);
    if (!clicked) {
      throw new Error(`Popup row action not found: ${rowSelector} / ${rowText} / ${buttonSelector}`);
    }
  }

  async fill(selector, value) {
    const filled = await this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) {
        return false;
      }
      const prototype = element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      element.focus();
      setter?.call(element, ${JSON.stringify(value)});
      element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
    if (!filled) throw new Error(`Popup input not found: ${selector}`);
  }

  async inputValue(selector) {
    return this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      return element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLSelectElement
        ? element.value
        : null;
    })()`);
  }

  async selection(selector) {
    return this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) {
        return null;
      }
      const start = element.selectionStart ?? 0;
      const end = element.selectionEnd ?? start;
      return {
        start,
        end,
        text: element.value.slice(start, end),
        focused: document.activeElement === element,
      };
    })()`);
  }

  async replaceSelection(selector, value) {
    const replaced = await this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) {
        return false;
      }
      const start = element.selectionStart ?? 0;
      const end = element.selectionEnd ?? start;
      element.setRangeText(${JSON.stringify(value)}, start, end, "end");
      element.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        inputType: "insertReplacementText",
        data: ${JSON.stringify(value)},
      }));
      return true;
    })()`);
    if (!replaced) throw new Error(`Popup input not found: ${selector}`);
  }

  async screenshotBase64() {
    const result = await this.send("Page.captureScreenshot", { format: "png" });
    return result.data;
  }

  async reload() {
    await this.send("Page.reload", { ignoreCache: true });
    await delay(100);
    await this.waitFor("document.readyState === 'complete'");
  }

  async close() {
    await this.send("Page.close").catch(() => undefined);
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const targets = await this.browserSession.send("Target.getTargets");
      if (!targets.targetInfos.some((target) => target.targetId === this.targetId)) break;
      await delay(25);
    }
    this.browserSession.off("Target.receivedMessageFromTarget", this.handleMessage);
  }

  async send(method, params = {}) {
    const id = this.nextCommandId;
    this.nextCommandId += 1;
    const response = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    await this.browserSession.send("Target.sendMessageToTarget", {
      sessionId: this.sessionId,
      message: JSON.stringify({ id, method, params }),
    });
    return response;
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
