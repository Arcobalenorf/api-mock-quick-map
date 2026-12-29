import type { MatchExplanation } from "./rule-matcher";

export interface InspectedRule {
  temporary?: boolean;
  shadowed?: boolean;
  id: string;
  name: string;
  revision: number;
  variantId: string;
  explanation: MatchExplanation;
}

export interface RuntimeInspection {
  connected: boolean;
  snapshotId: string | null;
  pageOrigin: string | null;
  strict: boolean;
  checkedAt: number;
  rules: InspectedRule[];
}
