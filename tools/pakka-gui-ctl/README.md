# Pakka GUI Windows acceptance driver

Use this tool to exercise Pakka GUI in a real Windows WebView2 window while keeping the foreground window, mouse and system clipboard available. Each launch creates its own test directory for GUI state, WebView2, the default test `PAKKA_HOME` and the agent configuration. Use isolated Runtime fixtures and keep the directory until any Runtime started there has stopped.

## Build and launch

Run from the repository root in PowerShell 7. Build the regular GUI assets and use a dedicated Cargo target directory so the test EXE and release build do not share a file.

```powershell
npm ci
npm run build
npm ci --prefix tools/pakka-gui-ctl
$env:CARGO_TARGET_DIR = Join-Path $PWD 'apps/tauri/target/dev-driver'
cargo build --locked --manifest-path apps/tauri/src-tauri/Cargo.toml --features dev-driver,custom-protocol
$ctl = 'tools/pakka-gui-ctl/cli.mjs'
$exe = Join-Path $env:CARGO_TARGET_DIR 'debug/pakka-gui-native.exe'
$launch = node $ctl session launch $exe | ConvertFrom-Json
if (-not $launch.ok) { throw $launch.data.error }
$session = $launch.data.session
'{"op":"snapshot"}' | node $ctl send $session
```

`session relaunch` preserves the test directory and Windows device login. `session close` exits the GUI and its WebView2 children. A Pakka Runtime started through the test GUI can remain running. The built-in test instance is under `$session\runtime`. Query it with `runtime-status` and stop it using the GUI's normal stop action before closing the driver when your scenario does not require an independent Runtime.

### Provider sign-in

The Windows `dev-driver` build never opens the system browser for a provider link. The driver simulates the OS handoff with a one-shot `dialog-expect` prompt: `{"kind":"confirm","title":"provider-link","message":"https://auth.openai.com"}`. Only the origin is reported. An `approve` reply simulates acceptance, while a missing expectation, timeout or decline simulates an unavailable browser. Use synthetic notices and callbacks. Verify copying in the GUI fixture with its private clipboard; do not put a login URL on the system clipboard. A real browser would inherit the driver's temporary profile and could start its first-run setup.

## Observe, act and verify

`send` reads one JSON object from standard input. Use only the current snapshot's `ref` for `click`, `type`, `paste-isolated` and `scroll`. References expire when the observed Accessibility tree changes. Read a fresh snapshot after an action.

| Command                                            | Fields                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `snapshot`, `screenshot`, `logs`, `runtime-status` | None                                                                                             |
| `click`                                            | `ref`                                                                                            |
| `type`                                             | `ref`, `text`, optional `replace`                                                                |
| `paste-isolated`                                   | `ref` for the closed pairing input, `text` with the fixture link                                 |
| `key`, `scroll`, `resize`                          | `keys`, or `ref` and `delta`, or `width` and `height`                                            |
| `wait`                                             | `kind`, optional `timeout` in milliseconds, `value` for `text` or for `visible` as `{role,name}` |
| `layout-audit`                                     | Optional `matrix: true` for sixteen viewport and scale combinations                              |
| `dialog-expect`, `dialog-pending`, `dialog-reply`  | `prompt`, none, or `seq` and `reply`                                                             |
| `deeplink`                                         | `uri` with an isolated `pakka://pair` fixture                                                    |

Wait kinds are `visible`, `text`, `dialog`, `dom-stable` and `network-idle`. Add a wait condition as `verify` to a write command when the result can be observed in the same call. For example, after choosing the current reference in a snapshot, submit `{"op":"click","ref":"s1:e3","verify":{"kind":"visible","value":{"role":"button","name":"确认并连接"}}}`. A standalone click with a successful dispatch reports `unverified`. The tool reports `unknown` when a dispatched action or its verification is interrupted and blocks subsequent writes. Observe what happened, take a new snapshot, and send `{"op":"reconcile","epoch":2,"text":"<observed result>"}` using the observed epoch and text. The tool does not replay the action.

For a native confirmation, use `dialog-expect` with the exact `prompt` fields `kind`, `title` and `message`. Trigger the UI action, read the pending `seq`, then use `dialog-reply` with the corresponding `reply.kind`. The choices are `approve` or `decline` for `confirm` and `pick` or `cancel` for `directory` or `release_file`. `pick` also requires `path`. Send `null` as `message` for pickers. Unanticipated and expired dialogs are refused. The chosen path still goes through the native command's validation.

The versioned `reopen-local` operation exercises GUI reopen while the isolated default Runtime stays alive. Start and pair that Runtime through the GUI, return to the overview and run `{"op":"reopen-local","version":1}`. It checks the same Runtime PID and Session ID after the GUI reconnects.

## Evidence

Screenshots, layout results and failure evidence are stored under the test directory. Keep pairing links on standard input and treat the test directory as private because it contains isolated login and lease data. For an open lease, use `node $ctl session close $session` to exit the GUI. The driver checks WebView2 rendering, interactions and native host callbacks in the Debug build. Verify production EXE identity and installed NSIS or MSI launch behavior separately. Use `cu` for actual OS dialog rendering, system IME, system DPI transitions and the final installed-app smoke when that evidence is needed.
