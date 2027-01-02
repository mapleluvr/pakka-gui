import { useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { clearDiagnostics, diagnosticSnapshot } from "../../integrations/pakka/diagnostics.js";

export function LocalDiagnostics() {
  const [snapshot, set] = useState<ReturnType<typeof diagnosticSnapshot>>();
  const refresh = () => set(diagnosticSnapshot());
  return (
    <details
      className="panel-details"
      onToggle={(e) => (e.currentTarget.open ? refresh() : set(undefined))}
    >
      <summary>本次连接诊断</summary>
      {snapshot && (
        <>
          <p className="muted">
            仅本窗口最近 96
            条，时间为打开后的毫秒数。编号只在本次有效。缺少记录无法归因；交给端口不代表主机已接纳。
          </p>
          <div>
            <Button label="更新本地快照" variant="ghost" onClick={refresh} />
            <Button
              label="清空记录"
              variant="ghost"
              onClick={() => {
                clearDiagnostics();
                refresh();
              }}
            />
          </div>
          <p role="status">
            {snapshot.events.length} 条 · 已覆盖 {snapshot.discarded} 条
          </p>
          <pre
            className="fleet-mono"
            style={{
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              fontSize: "0.78rem",
              maxWidth: "100%",
            }}
          >
            {snapshot.events.map((event) => JSON.stringify(event)).join("\n")}
          </pre>
        </>
      )}
    </details>
  );
}
