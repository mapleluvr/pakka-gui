# Startup / Profile combined candidate

2026-12-06. Built source: GUI `4f6019063ec52bbf9c73a3a28669868eaa74d920` (`0.1.1-alpha06`, based on dev `0f12951`); Runtime `62e32105ebd52cfe9e4567da4c4f54aa99af8938` (Profile/provider-discovery base `d53240b`). These include Profile and alpha05 stop/discovery suppression and 650 ms connect fallback. Runtime dependencies PR #32/#35 were still open at validation; this combination is an isolated candidate.

Both repositories passed build/check; Runtime boundary and strict OpenSpec checks passed. Runtime focused regressions: 14 files, 72/72 cases, including a newly reproduced cold composed-Profile admission regression, its preparation/refusal/receipt fix, provider discovery, CLI launch and maintenance. GUI/Fleet/Bridge: 112/112; Rust: 34/34. Windows EXE/NSIS/MSI build passed with both standalone checks; EXE/NSIS version 0.1.1-alpha06, MSI 0.1.6. The build preserved 214 shared runtime exports; entry size alone is not the performance criterion.

The authorization tests observe receiving endpoints, including old RPC/asset/stream requests and late ping. Asset tests cover shared diamonds, single-root and cross-root cycles, late failure cleanup. Release and vault regressions exercise changed contents despite equal size/time. Profile catalog and editor rendered against the real isolated node after lazy loading, in fresh, warm and reopened scenarios.

Five samples per variant and scenario, with baseline/candidate order alternating. Baseline: Runtime `d53240b` + GUI `843e22c` (alpha05). Windows, Node 24.15.0, real Edge renderer, isolated data/config and local stub provider. All provider HTTP counts were zero. The measured model operation creates a Conversation requiring catalog admission; it does not perform inference or measure model response latency. Fresh data directories do not imply cold OS disk caches.

| Stage (median ms)                     | Baseline | Candidate |
| ------------------------------------- | -------: | --------: |
| Fresh instance control ready          |  34181.5 |    1602.2 |
| Fresh workbench render/mount          |    828.3 |     933.8 |
| Fresh first model-dependent create    |     18.9 |    1614.7 |
| Fresh serial flow wall time           |  35078.2 |    4569.4 |
| Warm existing-process workbench       |    981.9 |     831.0 |
| Warm first create                     |     18.8 |      21.8 |
| Warm serial flow wall time            |   1184.1 |    1028.6 |
| Original Session reopen control ready |  21286.1 |    1273.1 |
| Reopened workbench render/mount       |    645.7 |     801.5 |
| Reopened first create                 |     22.6 |    1325.5 |
| Reopen serial flow wall time          |  22113.2 |    3746.3 |

Candidate fresh control range 1383.0–1720.3 ms; baseline 33064.3–44839.9 ms. Fresh serial wall time range 4194.2–5112.7 ms versus 34065.0–45854.0 ms. Candidate reopen wall range 3437.8–4435.9 ms. Raw samples and dispersion are in the local evidence. Workbench rendering alone showed no consistent cold/reopen improvement; the principal gain is earlier control availability. Deferred model preparation adds a cold first-operation wait.

The serial wall measurement starts at CLI spawn and includes pairing, GUI loading/mount, model-dependent creation and catalog lookup. Edge uses a Node relay shim; it does not measure Tauri window creation, its stop-confirmation UI, Rust transport throughput or the total time from a native button click. Warm means attachment to the already-running process. Every reopen asserted the same Session ID.

A separate native host smoke used the candidate host-core through `LocalSupervisor` and `NativeTransport` with the real Runtime, in an isolated home. Two rounds: start→control 898/871 ms; start→pair/token exchange/authenticated hello 993/962 ms; graceful stop 986/972 ms. Original Session identity was preserved and both stops were confirmed. This is a native API smoke with two observations, not a native UI performance distribution.

Full local evidence package: `startup-profile-alpha06-evidence.zip`, 617043 bytes. SHA-256: `5fdae87e982cd5ee651f7958443e777910ddf0863217b3073a8f27cbcb431dce`. Contains exact artifact/source identities, raw tests, original and corrected benchmark harnesses/results, native probe and screenshots. Stored locally under the workspace backup directory; not uploaded or tracked. Verification does not deploy or alter production configuration.
