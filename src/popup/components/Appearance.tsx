import { t, languages, setLanguage, useLanguage, type Preference } from "../../i18n";
import { AlignJustify, Languages, Monitor, Moon, Palette, Rows2, Sun } from "lucide-react";
import { useEffect, useId, useState } from "react";

const themes = [
  ["system", "跟随系统", Monitor],
  ["light", "浅色", Sun],
  ["dark", "深色", Moon],
] as const;

const densities = [
  ["comfortable", "舒适", Rows2],
  ["compact", "紧凑", AlignJustify],
] as const;

function preferences() {
  const { theme, density } = document.documentElement.dataset;
  return { theme: theme ?? "system", density: density ?? "comfortable" };
}

export function Appearance() {
  const id = useId();
  const { preference, locale } = useLanguage();
  const [current, setCurrent] = useState(preferences);
  const [localOnly, setLocalOnly] = useState(false);
  useEffect(() => {
    const onSync = () => setCurrent(preferences());
    window.addEventListener("storage", onSync);
    return () => window.removeEventListener("storage", onSync);
  }, []);
  const choose = (key: keyof typeof current, value: string) => {
    document.documentElement.setAttribute("data-" + key, value);
    setCurrent(preferences());
    try {
      localStorage.setItem("apiMock." + key, value);
    } catch {
      setLocalOnly(true);
    }
  };
  return (
    <>
      <button
        type="button"
        className="icon-button appearance-trigger"
        popoverTarget={id}
        title={t("外观设置")}
        aria-label={t("外观设置")}
      >
        <Palette size={16} />
      </button>
      <div className="appearance-menu" id={id} popover="auto" aria-label={t("外观设置")}>
        <label className="language-picker">
          <span>
            <Languages size={15} />
            {t("语言")}
          </span>
          <select
            aria-label={t("语言")}
            value={preference}
            onChange={(event) => {
              if (!setLanguage(event.currentTarget.value as Preference)) setLocalOnly(true);
            }}
          >
            <option value="auto">
              {t("跟随浏览器")}
              {preference === "auto" && " · " + languages[locale]}
            </option>
            {Object.entries(languages).map(([code, name]) => (
              <option key={code} value={code} lang={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <h3>{t("主题")}</h3>
        <div className="appearance-themes" role="group" aria-label={t("主题")}>
          {themes.map(([value, title, Icon]) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === current.theme}
              onClick={() => choose("theme", value)}
            >
              <span className={"theme-preview theme-" + value} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span>
                <Icon size={13} />
                {t(title)}
              </span>
            </button>
          ))}
        </div>
        <h3>{t("请求列表密度")}</h3>
        <div className="segmented-control" role="group" aria-label={t("请求列表密度")}>
          {densities.map(([value, title, Icon]) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === current.density}
              onClick={() => choose("density", value)}
            >
              <Icon size={14} />
              {t(title)}
            </button>
          ))}
        </div>
        {localOnly && <small role="status">{t("此浏览器限制存储，设置仅在本页生效。")}</small>}
      </div>
    </>
  );
}
