const iframe = document.createElement("iframe");
iframe.src = chrome.runtime.getURL("frame.html");
iframe.dataset.apiMockConflictingFrame = "true";
iframe.hidden = true;
document.documentElement.append(iframe);
