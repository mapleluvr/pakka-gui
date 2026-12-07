import { useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import type { UiContext, ViewTarget } from "@pakka/webui-sdk";
import type { PakkaConnection } from "../integrations/pakka/connection.js";
import { saveHostRecovery } from "../features/settings/hostRecovery.js";

export function CapabilityNotice({
  connection,
  capability,
  feature,
  returnTo,
  ui,
}: {
  connection: PakkaConnection;
  capability: string;
  feature: string;
  returnTo: ViewTarget;
  ui: UiContext;
}) {
  const [error, setError] = useState("");
  async function manage() {
    if (connection.signal.aborted || ui.signal.aborted) return;
    try {
      saveHostRecovery(connection, { feature, label: capability, returnTo });
      await ui.open({ plugin: "host-version", view: "manage" });
    } catch {
      setError("暂时无法保存返回位置，请先重试打开主机管理。");
    }
  }
  return (
    <div role="status" className="profile-feedback">
      <strong>此主机尚未提供{capability}</strong>
      <p>请先核对 {connection.nodeName ?? "当前主机"} 的能力与运行版本。完成后可回到这里继续。</p>
      <Button label="检查主机并恢复此任务" variant="primary" onClick={() => void manage()} />
      {error && <p>{error}</p>}
    </div>
  );
}
