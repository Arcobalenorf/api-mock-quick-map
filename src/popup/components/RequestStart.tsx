import { t } from "../../i18n";
import { ArrowUpRight, ListRestart, Radio, RotateCw, SearchX } from "lucide-react";

export function RequestStart({
  filtered,
  recording,
  busy,
  onReload,
  onStart,
  onReset,
  onManual,
  onRefresh,
}: {
  filtered: boolean;
  recording: boolean;
  busy: boolean;
  onReload: () => void;
  onStart: () => void;
  onReset: () => void;
  onManual: () => void;
  onRefresh?: () => void;
}) {
  if (filtered)
    return (
      <div className="empty-state no-results">
        <SearchX size={28} />
        <span>{t("没有符合条件的请求")}</span>
        <button type="button" className="secondary-button" onClick={onReset}>
          {t("清除全部筛选")}
        </button>
      </div>
    );
  return (
    <div className={"empty-state request-start" + (recording ? " listening" : "")}>
      <SignalArt />
      <h2>{recording ? t("正在等待请求") : t("捕获第一条请求")}</h2>
      <p>
        {recording ? (
          <>
            {t("在目标页面操作，")}
            <br />
            {t("或刷新页面以捕获首屏请求。")}
          </>
        ) : (
          <>
            {t("记录当前页面的接口请求，")}
            <br />
            {t("选择一条即可修改响应或模拟异常。")}
          </>
        )}
      </p>
      <div className="start-actions">
        <button type="button" className="primary-button" disabled={busy} onClick={onReload}>
          <RotateCw size={16} />
          {recording ? t("刷新目标页面") : t("开启记录并刷新页面")}
        </button>
        {!recording && (
          <button type="button" className="secondary-button" disabled={busy} onClick={onStart}>
            <Radio size={16} />
            {t("仅开启记录")}
          </button>
        )}
      </div>
      <button type="button" className="link-button manual-start" disabled={busy} onClick={onManual}>
        {t("手动新建规则")} <ArrowUpRight size={14} />
      </button>
      {onRefresh && (
        <div className="start-state">
          <span>{t("接口记录已关闭")}</span>
          <button
            type="button"
            className="icon-button"
            title={t("重新读取请求列表（不刷新网页）")}
            aria-label={t("刷新请求")}
            disabled={busy}
            onClick={onRefresh}
          >
            <ListRestart size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

function SignalArt() {
  return (
    <div className="signal-art" aria-hidden="true">
      <svg viewBox="0 0 340 188" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <defs>
          <linearGradient id="lid" x1="0" x2=".65" y1="0" y2="1">
            <stop stopColor="#ffbb70" />
            <stop offset=".6" stopColor="#ff782d" />
            <stop offset="1" stopColor="#ff5717" />
          </linearGradient>
          <linearGradient id="edge">
            <stop stopColor="#ff7a26" />
            <stop offset=".48" stopColor="#fa5210" />
            <stop offset=".54" stopColor="#df3e07" />
            <stop offset="1" stopColor="#fd6521" />
          </linearGradient>
          <linearGradient id="base">
            <stop stopColor="var(--art-rim)" />
            <stop offset=".46" stopColor="var(--art-face)" />
            <stop offset=".54" stopColor="var(--art-rim)" />
            <stop offset=".95" stopColor="var(--art-side)" />
          </linearGradient>
          <path
            id="surface"
            d="M105 53 Q94 47 105 41 L158 12 Q170 6 182 12 L235 41 Q246 47 235 53 L182 82 Q170 88 158 82Z"
          />
          <path id="side" d="M99.5 47V58Q99.5 61 105 64L158 93Q170 99 182 93L235 64Q240.5 61 240.5 58V47Z" />
          <g id="server">
            <use href="#side" stroke="var(--art-stroke)" fill="url(#base)" />
            <use href="#surface" stroke="var(--art-stroke)" fill="var(--art-face)" />
            <path d="m120 68 21 11.5m65-5 17-9" stroke="var(--art-stroke)" strokeWidth="2.6" />
            <g transform="matrix(1 .54 0 1 0 0)">
              <circle fill="#1fb889" cx="108" cy="3.3" r="2" />
              <circle fill="#ff8f32" cx="114" cy="3.3" r="2" />
            </g>
          </g>
        </defs>
        <g stroke="var(--art-stroke)" strokeWidth="1.25">
          <path d="m16 56 48 26h27l29 16M42 144l41-22v-16l28-15m213-34-48 26h-27l-29 16m92 47-51-27v-16l-26-14M68 35l29 16m175-18-27 15" />
          <g fill="var(--paper)">
            <circle cx="42" cy="144" r="3" />
            <circle cx="16" cy="56" r="3" />
            <circle cx="324" cy="57" r="3" />
            <circle cx="312" cy="146" r="3" />
            <circle cx="68" cy="35" r="2.5" />
            <circle cx="272" cy="33" r="2.5" />
          </g>
          <path
            d="M20 113h32l36-20h42m86 2 50 28h37M103 74 51 46m177 8 37-20"
            stroke="#ff8840"
            strokeDasharray="3 5"
            className="traces"
          />
          <g stroke="#ff6922" fill="#ffa053">
            <circle cx="52" cy="113" r="2.5" />
            <circle cx="266" cy="123" r="2.5" />
            <circle cx="282" cy="80" r="2" />
          </g>
        </g>
        <use href="#server" y="70" className="art-stack" />
        <use href="#server" y="39" className="art-stack" />
        <g className="art-lid" transform="translate(0 5)">
          <use href="#side" fill="url(#edge)" stroke="#d94910" />
          <use href="#surface" fill="url(#lid)" stroke="#ff7725" />
          <use href="#surface" transform="translate(6.8 2) scale(.96)" stroke="#ffdfae" strokeOpacity=".65" />
          <g transform="matrix(1 .54 -1 .54 170 52)" stroke="#fff" strokeWidth="5">
            <path d="M-18-8H18M10-16L18-8 10 0M18 8H-18M-10 0-18 8-10 16" />
          </g>
        </g>
      </svg>
    </div>
  );
}
