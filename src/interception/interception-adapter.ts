import type { MockRule } from "../shared/types";

export type InterceptionCapability =
  | {
      available: true;
      mode: "debugger" | "proxy";
      features: {
        responseBody: boolean;
        requestBodyMatch: boolean;
        delay: boolean;
        networkFailure: boolean;
        streaming: boolean;
        devToolsCoexistence: boolean;
      };
    }
  | {
      available: false;
      mode: "observation-only";
      reason: string;
    };

export interface InterceptionAdapter {
  readonly id: string;
  getCapability(): Promise<InterceptionCapability>;
  synchronizeRules(rules: readonly MockRule[], revision?: number): Promise<void>;
  start(tabId: number): Promise<void>;
  stop(tabId: number): Promise<void>;
}
