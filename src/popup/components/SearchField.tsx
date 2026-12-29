import { Search, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { t } from "../../i18n";

interface SearchFieldProps {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}

export function SearchField({ value, placeholder, onChange }: SearchFieldProps) {
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const search = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.key !== "/" ||
        !searchInput.current ||
        document.querySelector(":popover-open,dialog[open]")
      )
        return;
      if (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable]"))
        return;
      event.preventDefault();
      searchInput.current.focus();
      searchInput.current.select();
    };
    window.addEventListener("keydown", search);
    return () => window.removeEventListener("keydown", search);
  }, []);
  return (
    <div className="search-field">
      <Search size={15} />
      <input
        type="search"
        ref={searchInput}
        aria-keyshortcuts="/"
        value={value}
        placeholder={placeholder}
        aria-label={t("搜索请求和规则")}
        onChange={(event) => onChange(event.target.value)}
      />
      {value ? (
        <button
          type="button"
          className="icon-button"
          title={t("清空搜索")}
          aria-label={t("清空搜索")}
          onClick={() => onChange("")}
        >
          <X size={14} />
        </button>
      ) : (
        <kbd aria-hidden="true">/</kbd>
      )}
    </div>
  );
}
