import type { HttpMethod } from "../../shared/types";

interface MethodBadgeProps {
  method: HttpMethod;
}

export function MethodBadge({ method }: MethodBadgeProps): React.JSX.Element {
  return <span className={`method-badge method-${method.toLowerCase()}`}>{method}</span>;
}
