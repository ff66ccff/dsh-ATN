export const styles = `
.mesh-v3 {
  --ink:var(--dsw-alias-label-primary, CanvasText);
  --muted:var(--dsw-alias-label-secondary, color-mix(in srgb,var(--ink) 70%,transparent));
  --base:var(--dsw-alias-bg-base, Canvas);
  --layer:var(--dsw-alias-bg-layer-2,color-mix(in srgb,var(--ink) 5%,var(--base)));
  --line:var(--dsw-alias-border-l1,color-mix(in srgb,var(--ink) 15%,transparent));
  --accent:var(--dsw-alias-state-business-primary,light-dark(#2858be,#93bcff));
  --good:var(--dsw-alias-state-success-primary,light-dark(#067353,#5ddcb6));
  --warn:var(--dsw-alias-state-warning-primary,light-dark(#895000,#ffcd7a));
  --bad:var(--dsw-alias-state-error-primary,light-dark(#ac3038,#ff9a9d));
  width:100%; height:100%; min-height:0; overflow:auto; padding:0 12px 14px;
  container-type:inline-size; overflow-wrap:anywhere; color:var(--ink); background:var(--base);
  font:inherit; font-size:13px; line-height:1.5; font-variant-numeric:tabular-nums;
}
.mesh-v3,.mesh-v3 * {box-sizing:border-box; min-width:0}
.mesh-v3 :is(h2,h3,p,dl,ol,li) {margin:0; padding:0}
.mesh-v3 :is(h2,.v3-line,h3) {display:flex; align-items:center; gap:6px; flex-wrap:wrap}
.mesh-v3 h2 {font-size:15px; letter-spacing:-.02em}
.mesh-v3 svg {color:var(--accent)}
.mesh-v3 h3 {font-size:13px; margin:16px 0 8px; justify-content:space-between}
.mesh-v3 small,.mesh-v3 dt,.mesh-v3 th {font-size:12px; color:var(--muted); font-weight:400}
.mesh-v3 p {margin:6px 0}
.mesh-v3 header {position:sticky; top:0; z-index:1; background:var(--base); padding:12px 0 8px}
.mesh-v3 header .v3-line {justify-content:space-between}
.mesh-v3 header small {display:block; margin:3px 0 10px}
.mesh-v3 .v3-tag {display:inline-block; font-size:12px; color:var(--accent); font-weight:600;
  border-radius:5px; padding:2px 6px; background:color-mix(in srgb,currentColor 9%,transparent)}
.mesh-v3 button,.mesh-v3 input {font:inherit; font-size:12px; max-width:100%; color:inherit; background:var(--base);
  border:1px solid var(--line); border-radius:6px; padding:5px 9px; white-space:normal; accent-color:var(--accent)}
.mesh-v3 button {cursor:pointer; font-weight:500; overflow-wrap:anywhere}
.mesh-v3 button:disabled {opacity:.55; cursor:default}
.mesh-v3 button:enabled:hover {background:color-mix(in srgb,currentColor 9%,var(--base))}
.mesh-v3 :focus-visible {outline:2px solid var(--accent); outline-offset:1px}
.mesh-v3 [role=tablist] {display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:2px;
  padding:3px; background:var(--layer); border-radius:9px}
.mesh-v3 [role=tab] {padding:6px 0; background:transparent; border-color:transparent; color:var(--muted)}
.mesh-v3 [aria-selected=true] {background:var(--base); color:var(--accent); font-weight:600;
  box-shadow:0 1px 3px #0001; border-color:var(--line)}
.mesh-v3 .v3-yield {display:flex; gap:6px; align-items:baseline; flex-wrap:wrap; margin:10px 0 14px}
.mesh-v3 .v3-yield span:last-of-type {margin-inline-start:auto; color:var(--muted); font-size:12px}
.mesh-v3 strong {font-size:27px; line-height:1.25; color:var(--good)}
.mesh-v3 progress {display:block; flex-basis:100%; width:100%; margin:4px 0; height:6px; border:0;
  border-radius:5px; background:var(--line); appearance:none; overflow:hidden}
.mesh-v3 progress::-webkit-progress-bar {background:transparent}
.mesh-v3 progress::-webkit-progress-value {background:var(--good); border-radius:5px}
.mesh-v3 progress::-moz-progress-bar {background:var(--good)}
.mesh-v3 .v3-tiles {display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); border:1px solid var(--line); border-radius:9px}
.mesh-v3 .v3-tiles div {margin:8px 0; padding:0 9px}
.mesh-v3 .v3-tiles div+div {border-left:1px solid var(--line)}
.mesh-v3 .v3-tiles b {display:block; font-size:16px}
.mesh-v3 li {list-style:none; padding:10px 0; border-top:1px solid var(--line)}
.mesh-v3 li .v3-line {justify-content:space-between}
.mesh-v3 dl>div {display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:6px;
  padding:7px 0; border-bottom:1px solid var(--line)}
.mesh-v3 dd {margin:0; text-align:end; font-weight:500}
.mesh-v3 table {width:100%; table-layout:fixed; border-collapse:collapse; margin:10px 0}
.mesh-v3 :is(th,td) {padding:6px; text-align:end}
.mesh-v3 th:first-child {text-align:start}
.mesh-v3 thead {background:var(--layer)}
.mesh-v3 .v3-note {background:color-mix(in srgb,currentColor 6%,transparent); padding:8px 10px;
  border-inline-start:3px solid currentColor; border-radius:5px; margin:8px 0; font-size:12px}
.mesh-v3 .v3-note button {margin:3px 4px 0 0}
.mesh-v3 .v3-primary {color:var(--accent); border-color:currentColor}
.mesh-v3 [data-tone=warn] {color:var(--warn)}
.mesh-v3 [data-tone=good] {color:var(--good)}
.mesh-v3 [data-tone=bad] {color:var(--bad)}
.mesh-v3 button[data-tone=bad] {border-color:color-mix(in srgb,currentColor 45%,transparent)}
.mesh-v3 fieldset {border:1px solid var(--line); margin:10px 0; padding:8px; border-radius:8px}
.mesh-v3 legend {padding:0 4px; font-size:12px}
.mesh-v3 fieldset label {display:flex; gap:6px; align-items:center; margin-bottom:7px}
.mesh-v3 .v3-pair {display:grid; grid-template-columns:minmax(0,2fr) minmax(0,1fr); gap:8px; margin-bottom:8px}
.mesh-v3 .v3-pair input {display:block; width:100%; margin-top:3px}
@container (max-width:250px) {
  .mesh-v3 [role=tab] {font-size:11px}
  .mesh-v3 header .v3-line {gap:4px}
  .mesh-v3 header button {padding-inline:5px}
}
`
