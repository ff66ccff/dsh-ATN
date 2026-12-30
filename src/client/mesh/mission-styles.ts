/** Scoped to the native seat. Inherit type, surface and state colors from DSH. */
export const styles = `
.mesh-mc {
  --ink: var(--dsw-alias-label-primary, CanvasText);
  --muted: var(--dsw-alias-label-secondary, color-mix(in srgb, var(--ink) 70%, transparent));
  --base: var(--dsw-alias-bg-base, Canvas);
  --surface: var(--dsw-alias-bg-layer-2, color-mix(in srgb, var(--ink) 4%, var(--base)));
  --line: var(--dsw-alias-border-l1, color-mix(in srgb, var(--ink) 16%, transparent));
  --accent: var(--dsw-alias-state-business-primary, light-dark(#2358bc,#92baff));
  --danger: var(--dsw-alias-state-error-primary, light-dark(#af3535,#ff938a));
  --good: var(--dsw-alias-state-success-primary, light-dark(#097353,#5ad8ad));
  --warn: var(--dsw-alias-state-warning-primary, light-dark(#905104,#ffd087));
  box-sizing:border-box; container-type:inline-size; font:inherit; font-size:13px; line-height:1.5;
  color:var(--ink); background:var(--base); font-variant-numeric:tabular-nums;
  width:100%; height:100%; min-width:0; min-height:0; overflow:auto; padding:12px; overflow-wrap:anywhere;
}
.mesh-mc * {box-sizing:border-box; min-width:0}
.mesh-mc [data-level=bad],.mesh-mc .mc-danger {color:var(--danger)}
.mesh-mc [data-level=warn] {color:var(--warn)}
.mesh-mc [data-level=ok] {color:var(--good)}
.mesh-mc [data-level=neutral],.mesh-mc .mc-meta,.mesh-mc small {color:var(--muted)}
.mesh-mc h2,.mesh-mc h3,.mesh-mc p {padding:0; margin:0}
.mesh-mc h2 {font-size:15px; display:flex; align-items:center; gap:6px; letter-spacing:-.02em}
.mesh-mc h2 svg {color:var(--accent)}
.mesh-mc h3 {display:flex; align-items:baseline; justify-content:space-between; gap:6px; font-size:13px; margin:14px 0 7px}
.mesh-mc small,.mesh-mc .mc-meta {font-size:12px; font-weight:400}
.mesh-mc p {margin:4px 0}
.mesh-mc code {display:inline-block; font:12px/1.5 ui-monospace,monospace; max-width:100%; padding:2px 5px; background:var(--surface); border-radius:4px}
.mesh-mc .mc-body {white-space:pre-wrap; margin:8px 0}
.mesh-mc .mc-row,.mesh-mc .mc-line {display:flex; align-items:center; gap:6px; flex-wrap:wrap}
.mesh-mc .mc-row {justify-content:space-between}
.mesh-mc header .mc-meta {margin:2px 0 10px}
.mesh-mc .mc-card {border-radius:10px; background:var(--base); border:1px solid var(--line); padding:10px; margin:8px 0}
.mesh-mc .mc-summary {background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 5%,var(--base)),var(--base) 70%)}
.mesh-mc .mc-badge:not([data-level]) {color:var(--accent)}
.mesh-mc .mc-badge {font-size:11.5px; font-weight:600; border-radius:9px; padding:2px 7px;
  background:color-mix(in srgb,currentColor 10%,transparent); display:inline-flex; align-items:center; gap:5px}
.mesh-mc .mc-badge i {width:6px; height:6px; border-radius:50%; background:currentColor}
.mesh-mc .mc-meter {display:grid; grid-template-columns:minmax(0,1fr) 32%; gap:10px; align-items:center; margin:6px 0; font-size:12px}
.mesh-mc .mc-track,.mesh-mc progress {display:block; width:100%; height:5px; border:0; border-radius:4px;
  background:var(--line); appearance:none; overflow:hidden; accent-color:currentColor}
.mesh-mc progress[data-level=ok] {color:var(--accent)}
.mesh-mc progress::-webkit-progress-bar {background:transparent}
.mesh-mc progress::-webkit-progress-value {background:currentColor; border-radius:4px}
.mesh-mc progress::-moz-progress-bar {background:currentColor}
.mesh-mc .mc-limit,.mesh-mc .mc-actions {border-top:1px solid var(--line); margin-top:9px; padding-top:8px}
.mesh-mc summary {cursor:pointer; font-size:12px}
.mesh-mc .mc-review,.mesh-mc .mc-alert {margin:7px 0; padding:8px 10px; background:var(--surface); border-radius:7px}
.mesh-mc .mc-review {flex:1 0 100%; border:1px solid var(--line); font-size:12px}
.mesh-mc .mc-alert {font-size:12px; border-inline-start:3px solid currentColor; background:color-mix(in srgb,currentColor 6%,transparent)}
.mesh-mc .mc-alert p {color:var(--ink); margin:2px 0 0}
.mesh-mc .mc-dock {position:sticky; top:-12px; background:var(--base); z-index:1; padding:5px 0}
.mesh-mc nav {display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); padding:3px; gap:2px; border-radius:9px; background:var(--surface)}
.mesh-mc button,.mesh-mc input,.mesh-mc select,.mesh-mc textarea {font:inherit; color:inherit; border:1px solid var(--line); border-radius:6px;
  padding:5px 8px; background:var(--base); max-width:100%}
.mesh-mc button {cursor:pointer; font-size:12px; line-height:1.4; white-space:normal; font-weight:500}
.mesh-mc .mc-danger {border-color:color-mix(in srgb,var(--danger) 34%,transparent)}
.mesh-mc nav button {background:transparent; border-color:transparent; padding:6px 0; color:var(--muted)}
.mesh-mc nav button[aria-pressed=true] {font-weight:600; background:var(--base); color:var(--accent); box-shadow:0 1px 4px #0001; border-color:var(--line)}
.mesh-mc .mc-primary {background:color-mix(in srgb,var(--accent) 10%,var(--base)); color:var(--accent)}
.mesh-mc button:disabled {opacity:.5; cursor:wait}
.mesh-mc button:enabled:hover,.mesh-mc summary:hover {background:color-mix(in srgb,currentColor 10%,transparent)}
.mesh-mc :focus-visible {outline:2px solid var(--accent); outline-offset:2px}
.mesh-mc form {display:grid; gap:8px; margin-top:8px}
.mesh-mc label {display:grid; gap:3px; font-size:12px}
.mesh-mc textarea {resize:vertical}
.mesh-mc .mc-pair {display:grid; grid-template-columns:1fr 1fr; gap:6px}
.mesh-mc .mc-map {display:block; width:100%; max-width:440px; margin:auto; border-radius:8px; background:var(--surface)}
.mesh-mc .mc-map [role=button] {cursor:pointer}
.mesh-mc .mc-map rect {fill:var(--base); stroke:var(--line)}
.mesh-mc .mc-map [role=button]:is(:hover,:focus-visible,[aria-pressed=true]) rect {stroke:var(--accent); stroke-width:1.5}
.mesh-mc .mc-map text {font-size:12px; fill:var(--ink)}
.mesh-mc .mc-map .mc-sub {font-size:10.5px; fill:var(--muted)}
.mesh-mc .mc-map .mc-state {font-size:11px; fill:currentColor}
.mesh-mc .mc-link {fill:none; stroke:var(--muted); stroke-dasharray:3 3}
.mesh-mc .mc-link.is-active {stroke:var(--accent); stroke-dasharray:none; opacity:.8}
@container (max-width:260px) {
  .mesh-mc .mc-meter,.mesh-mc .mc-pair {grid-template-columns:1fr; gap:4px}
  .mesh-mc nav button {font-size:11px}
}
`
