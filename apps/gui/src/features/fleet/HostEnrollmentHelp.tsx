export function HostEnrollmentHelp({ sessionId }: { sessionId?: string }) {
  return (
    <details className="host-version-details">
      <summary>在目标主机接入管理：操作步骤</summary>
      <HostEnrollmentSteps sessionId={sessionId} />
    </details>
  );
}
export function HostEnrollmentSteps({ sessionId }: { sessionId: string | undefined }) {
  return (
    <>
      <p>
        由目标主机的 OS 管理者操作。先正常停止原 Runtime，保留原 HOME 与 Session
        {sessionId ? `（${sessionId}）` : ""}。使用支持 host-management 的可信固定
        CLI；旧发行缺少此命令时，先按终端升级步骤更新。
      </p>
      <ol>
        <li>准备有效 TLS 叶证书及私钥，证书 SAN 须匹配管理地址；独立核对批准发行的来源和哈希。</li>
        <li>在目标机的私密目录保存 host-enrollment.json；将示例路径、地址和发行替换为实际目标：</li>
      </ol>
      <pre>
        {JSON.stringify(
          {
            cli: "D:/trusted/pakka/node_modules/@pakka/cli/dist/main.js",
            endpoint: "https://host.example:9443/host-management",
            listenHost: "0.0.0.0",
            cert: "D:/private/host-leaf.pem",
            key: "D:/private/host-key.pem",
            releases: ["D:/approved/release.json"],
          },
          null,
          2,
        )}
      </pre>
      <p>PowerShell：设置原 HOME，用同一可信 CLI 登记并运行管理服务。确认值从维护预览读取。</p>
      <pre>{`$env:PAKKA_HOME = 'D:/original/pakka-home'
$cli = 'D:/trusted/pakka/node_modules/@pakka/cli/dist/main.js'
$target = node $cli recover login | ConvertFrom-Json
node $cli host-management enroll D:/private/host-enrollment.json --confirm $target.sessionId
node $cli host-management serve`}</pre>
      <p>
        serve 是前台管理进程，须由 OS 管理者保持运行。另开终端，用原 HOME 正常启动原
        Runtime；回到此目标连接、登录，再点击「接入主机管理」，核对地址、原 Session 和证书。不要删除
        authority 或 writer claim；远端接入不提供恢复登录或数据回退权限。
      </p>
    </>
  );
}
