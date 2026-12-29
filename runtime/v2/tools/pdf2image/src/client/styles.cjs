'use strict';

/**
 * 面板样式：随插件生命周期挂载/卸载。
 *
 * 布局约定：
 *   .p2i-root      吸附高度、自己不滚
 *   .p2i-body      左（页面网格）+ 右（设置与预览）两栏；窄面板自动堆叠
 *   .p2i-scroll    唯一纵向滚动容器
 *
 * 颜色全部走 DSH 的主题变量（`--dsh-*` 优先、`--dsw-*` 兜底），深浅色自动跟随。
 */

const STYLE_ID = 'dsh-pdf2image-styles';

const STYLES = `
.p2i-root {
  --p2i-fg: var(--dsh-text-primary, var(--dsw-alias-label-primary, inherit));
  --p2i-fg-dim: var(--dsh-text-secondary, var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 72%, transparent)));
  --p2i-fg-faint: var(--dsh-text-tertiary, var(--dsw-alias-label-tertiary, color-mix(in srgb, currentColor 52%, transparent)));
  --p2i-border: var(--dsh-border-subtle, var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28)));
  --p2i-border-strong: var(--dsh-border, var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.45)));
  --p2i-surface: var(--dsh-surface-subtle, var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.06)));
  --p2i-surface-2: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
  --p2i-hover: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  --p2i-accent: var(--dsh-accent, var(--dsw-alias-state-business-primary, #4c8dff));
  --p2i-danger: var(--dsh-danger, var(--dsw-alias-state-error-primary, #e5484d));
  --p2i-success: var(--dsh-success, var(--dsw-alias-state-success-primary, #30a46c));
  --p2i-warn: var(--dsw-alias-state-warn-primary, #f5a524);
  --p2i-radius: var(--dsh-radius-md, var(--dsw-radius-md, 8px));
  --p2i-radius-sm: var(--dsh-radius-sm, var(--dsw-radius-sm, 6px));
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  flex: 1 1 auto;
  overflow: hidden;
  font-size: 13px;
  color: var(--p2i-fg);
  container-type: inline-size;
}

/* —— 顶部工具栏 —— */
.p2i-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 7px 9px;
  border-bottom: 1px solid var(--p2i-border);
  background: var(--p2i-surface);
}
.p2i-spacer { flex: 1 1 auto; }
.p2i-file {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 46%;
}
.p2i-file-name {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.p2i-file-meta { color: var(--p2i-fg-faint); font-size: 11.5px; white-space: nowrap; }

/* —— 按钮 —— */
.p2i-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: var(--p2i-radius-sm);
  border: 1px solid var(--p2i-border);
  background: transparent;
  color: var(--p2i-fg);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.5;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}
.p2i-btn:hover:not(:disabled) { background: var(--p2i-hover); }
.p2i-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.p2i-btn.primary {
  background: var(--p2i-accent);
  border-color: transparent;
  color: #fff;
  font-weight: 600;
}
.p2i-btn.primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--p2i-accent); }
.p2i-btn.danger { color: var(--p2i-danger); border-color: color-mix(in srgb, var(--p2i-danger) 45%, transparent); }
.p2i-btn.ghost { border-color: transparent; }
.p2i-btn.ghost:hover:not(:disabled) { background: var(--p2i-hover); }
.p2i-btn.tiny { padding: 2px 6px; font-size: 11.5px; }

/* —— 主体两栏：页面预览 1 份 : 导出设置与导出 2 份 —— */
.p2i-body {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(0, 2fr);
  min-height: 0;
  flex: 1 1 auto;
  overflow: hidden;
}
.p2i-col { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.p2i-col.right { border-left: 1px solid var(--p2i-border); background: var(--p2i-surface); }
/*
 * 右栏宽裕（主区整页打开、或拉宽了侧边栏）时，把设置区排成两列 ——
 * 1:2 分栏之后右栏本来就更宽，竖向一长条反而更难找。
 * 用 CSS 多列（不是 grid）：各段高度不一样，多列是「瀑布」，不会留一排空洞。
 */
@container (min-width: 700px) {
  .p2i-pane { display: block; columns: 2; column-gap: 9px; }
  .p2i-pane > * { break-inside: avoid; margin-bottom: 9px; }
}
/* 面板太窄（右侧栏默认宽度）：上下堆叠，且按 1:2 给高度（预览 1、设置与导出 2）。 */
@container (max-width: 660px) {
  .p2i-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) minmax(0, 2fr); }
  .p2i-col.right { border-left: none; border-top: 1px solid var(--p2i-border); }
}

/* —— 页面网格 —— */
.p2i-gridbar {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  padding: 6px 9px;
  border-bottom: 1px solid var(--p2i-border);
}
.p2i-count { color: var(--p2i-fg-faint); font-size: 11.5px; }
.p2i-scroll { overflow: auto; min-height: 0; flex: 1 1 auto; padding: 9px; }
.p2i-grid {
  display: grid;
  /* 左栏只占 1/3，卡片也得跟着瘦：一行至少放得下两张 */
  grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
  gap: 7px;
}
.p2i-page {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px;
  border-radius: var(--p2i-radius);
  border: 1.5px solid var(--p2i-border);
  background: var(--p2i-surface-2);
  cursor: pointer;
  user-select: none;
  transition: border-color 120ms ease, box-shadow 120ms ease, transform 120ms ease;
}
.p2i-page:hover { border-color: var(--p2i-border-strong); }
.p2i-page.selected {
  border-color: var(--p2i-accent);
  box-shadow: 0 0 0 1px var(--p2i-accent) inset, 0 2px 10px color-mix(in srgb, var(--p2i-accent) 26%, transparent);
}
.p2i-page.anchor { border-style: dashed; }
.p2i-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  border-radius: var(--p2i-radius-sm);
  overflow: hidden;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
}
.p2i-thumb img { display: block; width: 100%; height: 100%; object-fit: contain; background: #fff; }
.p2i-thumb.skeleton { background: linear-gradient(100deg, var(--p2i-surface) 30%, var(--p2i-hover) 50%, var(--p2i-surface) 70%); background-size: 220% 100%; animation: p2i-shimmer 1.3s linear infinite; }
.p2i-page-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 11px;
  color: var(--p2i-fg-dim);
}
.p2i-index { font-variant-numeric: tabular-nums; font-weight: 600; }
.p2i-badge {
  position: absolute;
  top: 8px;
  left: 8px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.42);
  color: #fff;
  font-size: 11px;
  border: 1.5px solid rgba(255, 255, 255, 0.75);
}
.p2i-page.selected .p2i-badge { background: var(--p2i-accent); border-color: #fff; }

/* —— 设置区 —— */
.p2i-pane { padding: 9px; display: flex; flex-direction: column; gap: 9px; }
.p2i-section {
  border: 1px solid var(--p2i-border);
  border-radius: var(--p2i-radius);
  background: var(--p2i-surface-2);
  overflow: hidden;
}
.p2i-section > header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  font-size: 12px;
  font-weight: 600;
  color: var(--p2i-fg-dim);
  border-bottom: 1px solid var(--p2i-border);
  background: var(--p2i-surface);
}
.p2i-section > div { padding: 9px; display: flex; flex-direction: column; gap: 8px; }
.p2i-row { display: flex; align-items: center; gap: 8px; }
.p2i-row.between { justify-content: space-between; }
.p2i-row.wrap { flex-wrap: wrap; }
.p2i-label { color: var(--p2i-fg-dim); font-size: 12px; min-width: 62px; }
.p2i-hint { color: var(--p2i-fg-faint); font-size: 11.5px; line-height: 1.5; }
.p2i-input, .p2i-select {
  flex: 1 1 auto;
  min-width: 0;
  padding: 3px 6px;
  border-radius: var(--p2i-radius-sm);
  border: 1px solid var(--p2i-border);
  background: transparent;
  color: var(--p2i-fg);
  font: inherit;
  font-size: 12.5px;
}
.p2i-input:focus, .p2i-select:focus { outline: 1px solid var(--p2i-accent); border-color: var(--p2i-accent); }
.p2i-number { width: 62px; flex: 0 0 auto; text-align: right; }
.p2i-modes { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
.p2i-mode {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 7px;
  border-radius: var(--p2i-radius-sm);
  border: 1px solid var(--p2i-border);
  background: transparent;
  color: var(--p2i-fg);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}
.p2i-mode:hover { background: var(--p2i-hover); }
.p2i-mode.active { border-color: var(--p2i-accent); background: color-mix(in srgb, var(--p2i-accent) 14%, transparent); font-weight: 600; }
.p2i-seg { display: inline-flex; border: 1px solid var(--p2i-border); border-radius: var(--p2i-radius-sm); overflow: hidden; }
.p2i-seg button {
  padding: 3px 8px;
  border: none;
  border-right: 1px solid var(--p2i-border);
  background: transparent;
  color: var(--p2i-fg);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.p2i-seg button:last-child { border-right: none; }
.p2i-seg button:hover { background: var(--p2i-hover); }
.p2i-seg button.active { background: var(--p2i-accent); color: #fff; font-weight: 600; }
.p2i-switch { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--p2i-fg-dim); cursor: pointer; }
.p2i-switch input { accent-color: var(--p2i-accent); }
.p2i-paper {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--p2i-radius-sm);
  background: color-mix(in srgb, var(--p2i-accent) 12%, transparent);
  color: var(--p2i-fg);
  font-size: 12px;
  line-height: 1.5;
}

/* —— 预览 —— */
.p2i-preview {
  border: 1px solid var(--p2i-border);
  border-radius: var(--p2i-radius);
  overflow: hidden;
  background: var(--p2i-surface-2);
}
.p2i-preview-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  border-bottom: 1px solid var(--p2i-border);
  background: var(--p2i-surface);
  font-size: 12px;
  font-weight: 600;
  color: var(--p2i-fg-dim);
}
.p2i-preview-body {
  max-height: 60vh;
  overflow: auto;
  padding: 9px;
  /* 这里**不能**用 flex 居中：flex 的 align-items: stretch 会把 <img> 撑到
     行的交叉尺寸（图片的固有高度），而宽度又被 max-width 夹住 —— 结果是
     「宽按容器缩、高按原图算」，预览图就变形了。用块级 + text-align 居中。 */
  text-align: center;
  background:
    linear-gradient(45deg, rgba(128, 128, 128, 0.14) 25%, transparent 25%) 0 0 / 16px 16px,
    linear-gradient(-45deg, rgba(128, 128, 128, 0.14) 25%, transparent 25%) 0 8px / 16px 16px,
    linear-gradient(45deg, transparent 75%, rgba(128, 128, 128, 0.14) 75%) 8px -8px / 16px 16px,
    linear-gradient(-45deg, transparent 75%, rgba(128, 128, 128, 0.14) 75%) -8px 0 / 16px 16px;
}
.p2i-preview-body img {
  display: inline-block;
  width: auto;
  height: auto;
  max-width: 100%;
  /* 两个方向都夹住 → 浏览器按原比例缩放，整张（哪怕两万像素高的长图）一眼看全 */
  max-height: 62vh;
  /* object-fit 只是保险：正常情况下 max-width/height + auto 就已经等比缩放了 */
  object-fit: contain;
  vertical-align: top;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.2);
  background: #fff;
}
/* 「原尺寸」档：不夹高度，按真实像素显示，容器里滚动着看细节 */
.p2i-preview-body.actual img { max-height: none; }
.p2i-preview-note { padding: 0 9px 8px; text-align: center; }
/* 多张纸时的缩略条：点哪张，上面就看哪张 */
.p2i-preview-strip {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(62px, 1fr));
  gap: 6px;
  padding: 0 9px 9px;
  max-height: 172px;
  overflow: auto;
}
.p2i-preview-strip button {
  padding: 0;
  border: 1.5px solid var(--p2i-border);
  border-radius: var(--p2i-radius-sm);
  background: #fff;
  color: var(--p2i-fg-dim);
  cursor: pointer;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  font: inherit;
}
.p2i-preview-strip button:hover { border-color: var(--p2i-border-strong); }
.p2i-preview-strip button.active { border-color: var(--p2i-accent); box-shadow: 0 0 0 1px var(--p2i-accent); }
.p2i-preview-strip img { display: block; width: 100%; height: auto; background: #fff; }
.p2i-preview-strip span { font-size: 10px; line-height: 1.4; color: var(--p2i-fg-faint); }
.p2i-preview-empty { padding: 22px 10px; text-align: center; color: var(--p2i-fg-faint); font-size: 12px; }
.p2i-stats { display: flex; flex-direction: column; gap: 3px; padding: 8px 9px; font-size: 12px; }
.p2i-stat { display: flex; align-items: baseline; gap: 6px; }
.p2i-stat b { font-weight: 600; font-variant-numeric: tabular-nums; }
.p2i-stat span { color: var(--p2i-fg-faint); }
.p2i-path { word-break: break-all; font-size: 11.5px; color: var(--p2i-fg-dim); }
.p2i-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

/* —— 进度 / 结果 —— */
.p2i-progress { display: flex; flex-direction: column; gap: 5px; }
.p2i-bar { height: 6px; border-radius: 999px; background: var(--p2i-hover); overflow: hidden; }
.p2i-bar > i { display: block; height: 100%; background: var(--p2i-accent); transition: width 200ms ease; }
.p2i-result { display: flex; flex-direction: column; gap: 4px; max-height: 220px; overflow: auto; }
.p2i-result-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: var(--p2i-radius-sm);
  background: var(--p2i-surface-2);
  font-size: 12px;
}
.p2i-result-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.p2i-result-size { color: var(--p2i-fg-faint); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.p2i-error {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  padding: 7px 9px;
  border-radius: var(--p2i-radius-sm);
  background: color-mix(in srgb, var(--p2i-danger) 14%, transparent);
  color: var(--p2i-fg);
  font-size: 12px;
  line-height: 1.5;
}
.p2i-error svg { color: var(--p2i-danger); flex: 0 0 auto; margin-top: 1px; }
.p2i-ok { background: color-mix(in srgb, var(--p2i-success) 14%, transparent); }
.p2i-ok svg { color: var(--p2i-success); }

/* —— 拖拽上传 —— */
.p2i-drop {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: color-mix(in srgb, var(--p2i-accent) 18%, rgba(0, 0, 0, 0.55));
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  pointer-events: none;
}
.p2i-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 34px 18px; text-align: center; color: var(--p2i-fg-dim); }
.p2i-empty h3 { margin: 0; font-size: 14px; color: var(--p2i-fg); }
.p2i-empty p { margin: 0; font-size: 12px; line-height: 1.6; color: var(--p2i-fg-faint); max-width: 340px; }
.p2i-empty .p2i-btn { font-size: 13px; padding: 6px 12px; }

/* —— 转圈 —— */
.p2i-spinner {
  display: inline-block;
  width: 13px;
  height: 13px;
  border: 2px solid color-mix(in srgb, currentColor 30%, transparent);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: p2i-spin 0.7s linear infinite;
}
@keyframes p2i-spin { to { transform: rotate(360deg); } }
@keyframes p2i-shimmer { from { background-position: 120% 0; } to { background-position: -120% 0; } }

/* —— 窄面板下更紧凑 —— */
@container (max-width: 560px) {
  .p2i-grid { grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 6px; }
  .p2i-label { min-width: 52px; }
  .p2i-modes { grid-template-columns: 1fr; }
}
`;

/**
 * 挂样式表（幂等：已存在就跳过）。
 * @returns {Function} 卸载函数。
 */
function installStyles() {
    if (typeof document === 'undefined') return () => {};
    if (document.getElementById(STYLE_ID) !== null) return () => {};
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLES;
    document.head.appendChild(style);
    return () => {
        const existing = document.getElementById(STYLE_ID);
        if (existing !== null) existing.remove();
    };
}

module.exports = { STYLE_ID, STYLES, installStyles };
