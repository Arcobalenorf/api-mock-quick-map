import { diagnosticText } from "../../i18n/diagnostics";
import { t } from "../../i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, ChevronDown, Plus, Trash2, Pencil, Copy, Search, X, Check } from "lucide-react";
import { parseTree, pointer, serializeTree, type FieldEdit, type JsonNode } from "../../domain/json-patch";

interface Row {
  name: string;
  path: string;
  wild: string;
  depth: number;
  node: JsonNode;
}
type Change = Row & { op: FieldEdit["op"] };
interface Props {
  source: string;
  changed?: FieldEdit[];
  onEdit?: (edit: FieldEdit) => void;
}

const container = (node: JsonNode) => node.kind === "array" || node.kind === "object";

function visibleRows(
  root: JsonNode,
  rootLabel: string,
  query: string,
  open: Set<string>,
  limit: number,
): Row[] {
  const rows: Row[] = [];
  const add = (node: JsonNode, name: string, path: string, wild: string, depth: number) => {
    if (rows.length > limit) return;
    if (!query || name.toLowerCase().includes(query) || node.raw.toLowerCase().includes(query)) {
      rows.push({ name, path, wild, depth, node });
    }
    if (!query && !open.has(path)) return;
    for (const [key, child] of node.children) {
      add(child, key, path + pointer(key), wild + (node.kind === "array" ? "/*" : pointer(key)), depth + 1);
      if (rows.length > limit) break;
    }
  };
  add(root, rootLabel, "", "", 0);
  return rows;
}

export function JsonTree({ source, changed, onEdit }: Props) {
  const parsed = useMemo(() => {
    try {
      return { root: parseTree(source) };
    } catch (cause) {
      return { error: (cause as Error).message };
    }
  }, [source]);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(150);
  const [expanded, setExpanded] = useState<Set<string> | null>(null);
  const [action, setAction] = useState<Change | null>(null);
  const [notice, setNotice] = useState("");
  const search = query.trim().toLowerCase();
  const open = useMemo(
    () =>
      expanded ??
      new Set([
        "",
        ...(parsed.root?.children ?? [])
          .filter(([, node]) => container(node) && node.children.length <= 12)
          .slice(0, 8)
          .map(([key]) => pointer(key)),
      ]),
    [expanded, parsed],
  );
  const rootLabel = t("根节点");
  const rows = useMemo(
    () => (parsed.root ? visibleRows(parsed.root, rootLabel, search, open, limit) : []),
    [parsed, rootLabel, search, open, limit],
  );
  const toggle = (path: string) => {
    const next = new Set(open);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setExpanded(next);
  };
  const copy = (value: string) => {
    void navigator.clipboard.writeText(value).then(
      () => setNotice(t("已复制")),
      () => setNotice(t("复制失败")),
    );
    window.setTimeout(() => setNotice(""), 1400);
  };
  if (!parsed.root)
    return (
      <div className="tree-error" role="alert">
        {diagnosticText(parsed.error ?? "")}
      </div>
    );
  return (
    <section className="json-tree" aria-label={t("JSON 树")}>
      <div className="tree-search">
        <Search size={14} />
        <input
          type="search"
          aria-label={t("搜索字段或值")}
          placeholder={t("搜索字段或值")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setLimit(150);
            setAction(null);
          }}
        />
        {notice && <small role="status">{notice}</small>}
        <button
          className="link-button"
          type="button"
          onClick={() => {
            setQuery("");
            setExpanded(open.size > 1 ? new Set([""]) : null);
            setAction(null);
          }}
        >
          {open.size > 1 ? t("收起") : t("展开")}
        </button>
      </div>
      <div className="tree-rows">
        {!rows.length && <p className="tree-empty">{t("没有找到匹配的字段或值")}</p>}
        {rows.slice(0, limit).map((row) => {
          const { path, wild, node, name, depth } = row;
          const label = path || t("根节点");
          const branch = container(node);
          const active = changed?.some((edit) => edit.path === path || (edit.all && edit.path === wild));
          const start = (op: Change["op"]) => setAction({ ...row, op });
          const prefix = search ? 0 : Math.min(6, depth);
          return (
            <div key={path} className={active ? "tree-entry changed" : "tree-entry"}>
              <div className="tree-line" style={{ paddingLeft: 4 + prefix * 12 }}>
                <button
                  className="tree-label"
                  type="button"
                  aria-expanded={branch && !search ? open.has(path) : undefined}
                  title={label + (branch ? "" : " · " + node.raw.slice(0, 300))}
                  onClick={() => {
                    if (branch) {
                      if (search) {
                        const parts = path.split("/");
                        setExpanded(new Set(parts.map((_, i) => parts.slice(0, i + 1).join("/"))));
                        setQuery("");
                      } else toggle(path);
                    } else if (onEdit) start("replace");
                    else copy(node.raw);
                  }}
                >
                  {branch ? (
                    open.has(path) && !search ? (
                      <ChevronDown size={14} />
                    ) : (
                      <ChevronRight size={14} />
                    )
                  ) : (
                    <i />
                  )}
                  <b>{search ? label : name || '""'}</b>
                  <span className={"value-" + node.kind}>
                    {branch
                      ? node.kind === "array"
                        ? "[" + node.children.length + "]"
                        : "{" + node.children.length + "}"
                      : node.raw}
                  </span>
                </button>
                <div className="tree-buttons">
                  {onEdit && branch && (
                    <button
                      type="button"
                      title={node.kind === "array" ? t("追加元素") : t("新增字段")}
                      aria-label={t("新增 ") + label}
                      onClick={() => start(node.kind === "array" ? "append" : "add")}
                    >
                      <Plus size={13} />
                    </button>
                  )}
                  {onEdit && (
                    <button
                      type="button"
                      title={t("修改值")}
                      aria-label={t("修改 ") + label}
                      onClick={() => start("replace")}
                    >
                      <Pencil size={13} />
                    </button>
                  )}
                  {onEdit && path && (
                    <button
                      type="button"
                      className="tree-remove"
                      title={t("删除")}
                      aria-label={t("删除 ") + label}
                      onClick={() => start("remove")}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                  {!onEdit && (
                    <button
                      type="button"
                      title={t("复制值")}
                      aria-label={t("复制值 ") + label}
                      onClick={() => copy(serializeTree(node))}
                    >
                      <Copy size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    title={t("复制字段路径")}
                    aria-label={t("复制路径 ") + label}
                    onClick={() => copy(path)}
                  >
                    /
                  </button>
                </div>
              </div>
              {action?.path === path && onEdit && (
                <EditValue
                  key={action.op}
                  action={action}
                  cancel={() => setAction(null)}
                  submit={(edit) => {
                    onEdit(edit);
                    if (branch) setExpanded(new Set([...open, path]));
                    setAction(null);
                  }}
                />
              )}
            </div>
          );
        })}
        {rows.length > limit && (
          <button className="link-button" type="button" onClick={() => setLimit(limit + 150)}>
            {t("继续显示 150 项")}
          </button>
        )}
      </div>
    </section>
  );
}

const operations = { replace: "修改", add: "新增字段", append: "追加元素", remove: "删除" } as const;

function EditValue({
  action,
  cancel,
  submit,
}: {
  action: Change;
  cancel: () => void;
  submit: (edit: FieldEdit) => void;
}) {
  const { node, path, op, wild } = action;
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const [key, setKey] = useState("");
  const [all, setAll] = useState(false);
  const [error, setError] = useState("");
  const [type, setType] = useState(op !== "replace" ? "string" : container(node) ? "json" : node.kind);
  const [value, setValue] = useState<string>(() =>
    op !== "replace" ? "" : node.kind === "string" ? (JSON.parse(node.raw) as string) : serializeTree(node),
  );
  const changeType = (next: string) => {
    setType(next);
    if (next === "boolean") setValue(value === "false" ? "false" : "true");
    if (next === "null") setValue("null");
  };
  const confirm = () => {
    try {
      if (op === "add" && !key) throw new Error(t("请输入字段名"));
      const edit: FieldEdit = {
        op,
        path: (all ? wild : path) + (op === "add" ? pointer(key) : ""),
        ...(all ? { all } : {}),
      };
      if (op !== "remove") {
        edit.value = type === "string" ? JSON.stringify(value) : value.trim();
        if (type === "number" && parseTree(edit.value).kind !== "number") throw new Error(t("请输入数字"));
        parseTree(edit.value);
      }
      submit(edit);
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  return (
    <div
      ref={box}
      className="tree-change"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          cancel();
        } else if (
          event.key === "Enter" &&
          (event.metaKey || event.ctrlKey || event.target instanceof HTMLInputElement)
        ) {
          event.preventDefault();
          event.stopPropagation();
          confirm();
        }
      }}
    >
      <div className="tree-change-title">
        <strong>{t(operations[op])}</strong>
        <code>{(all ? wild : path) || t("根节点")}</code>
        <button type="button" aria-label={t("取消字段修改")} className="icon-button" onClick={cancel}>
          <X size={14} />
        </button>
      </div>
      {op === "add" && (
        <input
          autoFocus
          placeholder={t("字段名")}
          aria-label={t("字段名")}
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      )}
      {op !== "remove" && (
        <div className="tree-value">
          <select aria-label={t("值类型")} value={type} onChange={(event) => changeType(event.target.value)}>
            <option value="string">{t("字符串")}</option>
            <option value="number">{t("数字")}</option>
            <option value="boolean">{t("布尔")}</option>
            <option value="null">null</option>
            <option value="json">JSON</option>
          </select>
          {type === "boolean" ? (
            <select aria-label={t("字段值")} value={value} onChange={(event) => setValue(event.target.value)}>
              <option>true</option>
              <option>false</option>
            </select>
          ) : type === "json" || value.includes("\n") ? (
            <textarea
              autoFocus={op !== "add"}
              aria-label={t("字段值")}
              rows={3}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          ) : (
            <input
              autoFocus={op !== "add"}
              disabled={type === "null"}
              aria-label={t("字段值")}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          )}
        </div>
      )}
      <div className="tree-change-actions">
        {wild !== path && !(op === "remove" && wild.endsWith("/*")) && (
          <label>
            <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
            {t("数组全部项")}
          </label>
        )}
        <button type="button" className="primary-button compact-button" onClick={confirm}>
          <Check size={13} />
          {op === "remove" ? t("确认删除") : t("确认修改")}
        </button>
      </div>
      {error && (
        <small className="notice-error" role="alert">
          {diagnosticText(error)}
        </small>
      )}
    </div>
  );
}
