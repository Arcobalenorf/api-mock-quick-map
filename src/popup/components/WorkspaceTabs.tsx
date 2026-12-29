import { t } from "../../i18n";
import { Activity, Braces, Layers, Stethoscope } from "lucide-react";

const views = [
  { id: "requests", label: "请求", Icon: Activity },
  { id: "rules", label: "规则", Icon: Braces },
  { id: "diagnostics", label: "诊断", Icon: Stethoscope },
  { id: "scenarios", label: "场景", Icon: Layers },
] as const;

export type DashboardView = (typeof views)[number]["id"];

export function WorkspaceTabs({
  wide,
  active,
  counts,
  onChange,
}: {
  wide: boolean;
  active: DashboardView;
  counts: Record<DashboardView, number>;
  onChange: (view: DashboardView) => void;
}) {
  return (
    <nav
      className="dashboard-tabs"
      role="tablist"
      aria-label={t("工作区视图")}
      aria-orientation={wide ? "vertical" : "horizontal"}
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey) return;
        const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        const index = tabs.findIndex((tab) => tab === event.target);
        if (index < 0) return;
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : event.key === (wide ? "ArrowDown" : "ArrowRight")
                ? (index + 1) % tabs.length
                : event.key === (wide ? "ArrowUp" : "ArrowLeft")
                  ? (index + tabs.length - 1) % tabs.length
                  : -1;
        if (next < 0) return;
        event.preventDefault();
        tabs[next]?.focus();
        tabs[next]?.click();
      }}
    >
      {views.map(({ id, label, Icon }) => {
        const count = counts[id];
        return (
          <button
            type="button"
            role="tab"
            key={id}
            id={"tab-" + id}
            aria-selected={id === active}
            tabIndex={id === active ? 0 : -1}
            aria-controls="workspace"
            className={id === active ? "dashboard-tab dashboard-tab-active" : "dashboard-tab"}
            onClick={() => onChange(id)}
          >
            <Icon size={15} />
            <span>{t(label)}</span>
            {count > 0 && <small title={String(count)}>{count > 99 ? "99+" : count}</small>}
          </button>
        );
      })}
    </nav>
  );
}
