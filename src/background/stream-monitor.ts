import type { DiscoveredRequest, NetworkActivity } from "../shared/types";

// Metadata only. Never retain WebSocket payloads, SSE values or handshake headers.
export class StreamMonitor {
  private readonly items = new Map<string, NetworkActivity>();

  clear(prefix: string) {
    for (const id of this.items.keys()) if (id.startsWith(prefix)) this.items.delete(id);
  }

  list(tabId: number) {
    return [...this.items.values()].filter((item) => item.id.startsWith(tabId + ":"));
  }

  accept(id: string, method: string, params: object, context: DiscoveredRequest["context"]) {
    const event = params as {
      url?: string;
      type?: string;
      request?: { url?: string };
      response?: { status?: number };
      dataLength?: number;
    };
    const socket = method === "Network.webSocketCreated";
    if (socket || (method === "Network.requestWillBeSent" && event.type === "EventSource")) {
      const raw = socket ? event.url : event.request?.url;
      if (typeof raw !== "string" || !/^(https?|wss?):\/\//.test(raw)) return false;
      const url = raw.split(/[?#]/, 1)[0]!.slice(0, 2048);
      this.items.set(id, {
        id,
        url,
        transport: socket ? "WebSocket" : "SSE",
        context,
        method: "GET",
        startedAt: Date.now(),
        statusCode: null,
        sent: 0,
        received: 0,
        bytes: 0,
      });
      if (this.items.size > 300) {
        const oldest = [...this.items.values()].find((item) => item.endedAt);
        this.items.delete(oldest?.id ?? this.items.keys().next().value!);
      }
      return true;
    }
    const item = this.items.get(id);
    if (!item) return false;
    switch (method) {
      case "Network.responseReceived":
      case "Network.webSocketHandshakeResponseReceived":
        if (typeof event.response?.status === "number") item.statusCode = event.response.status;
        break;
      case "Network.webSocketFrameReceived":
      case "Network.eventSourceMessageReceived":
        item.received++;
        break;
      case "Network.webSocketFrameSent":
        item.sent++;
        break;
      case "Network.dataReceived":
        item.bytes += event.dataLength ?? 0;
        break;
      case "Network.webSocketFrameError":
        item.failed = true;
        break;
      case "Network.webSocketClosed":
      case "Network.loadingFailed":
      case "Network.loadingFinished":
        item.endedAt = Date.now();
        item.failed ||= method === "Network.loadingFailed";
        break;
      case "Network.requestWillBeSent":
        this.items.delete(id);
        return false;
    }
    return true;
  }
}
