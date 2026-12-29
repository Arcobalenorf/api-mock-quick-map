import type { InterceptionAdapter, InterceptionCapability } from "./interception-adapter";

export class ObservationOnlyAdapter implements InterceptionAdapter {
  readonly id = "observation-only";

  async getCapability(): Promise<InterceptionCapability> {
    return {
      available: false,
      mode: "observation-only",
      reason:
        "Original bodies can be captured with debugger, but no response-replacement adapter is connected.",
    };
  }

  async synchronizeRules(): Promise<void> {
    return Promise.resolve();
  }

  async start(): Promise<void> {
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    return Promise.resolve();
  }
}
