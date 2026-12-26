# Offline runtime verification

## Published alpha.2 Profile and local package

At `c354f18`, `npm run build` and `npm pack --ignore-scripts --pack-destination .scratch/runtime-next` produced dsh-atn-1.0.0-alpha.1.tgz (SHA-256 `10382c5035fbdd6cc47ae99e4281863da3d74ee836a308770f14c4b949ef271b`).
The probe unpacked the tarball unchanged into a fresh Profile's node_modules, with a junction to the isolated CLI installation's @deepseek-ai peers. The installation was reused read-only. No registry installation into a user Profile was attempted.

The local probe ran as `node probe.mjs <isolated-cli-directory>` in ignored scratch storage. Node v24.24.0 launched published @deepseek-ai/dsh, dsh-app-boot and the runtime, all 0.4.0-alpha.2. It used a child environment allowlist, temporary HOME and DSH_HOME, an empty launch environment snapshot, and the CLI's INSTALL_ANCHOR. It called initProfile, loadProfile, runProfile and shutdown. No Sidebar, real model or credential was used.

- Both the loaded layers and startedBundles were `["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","dsh-atn"]`. skippedBundles was empty.
- The atn, preset-atn, cce, preset-cce, vaf and preset-vaf rows all reported disabled=false and fiber state 2. The atn and sessions services were present.
- The first probe exited 1 on an extra assumption that the webServer service would be absent. The diagnostic rerun checked the six enabled rows, services, loaded bundle and skips, then exited 0. It confirmed one TCPServerWrap and webServer present despite disabled web-runtime, remote-connection, modules, HMR and telemetry rows. The CLI arguments included `--no-open --host 127.0.0.1 --port 0`. This proves package boot with no model calls. It does not establish the absence of listeners or validate a live provider.
