/* ============================================================================
   组卷选题卡片 · assets/question-pick-card.js
   ----------------------------------------------------------------------------
   - 两种显示模式：完整显示（.q-card）| 简化列表（.pg-simple-item），与精品卷
     「试题详情」共用同一 localStorage 偏好键（physics-bank-v2.paper.detailStyle.v1）；
   - 题干正文/题型 chip/元数据条统一走 app.js 暴露的 window.__pbQuestionRender
     （即精品卷同一套 renderQuestionBody 渲染器）；未就绪时回退到 excerpt 文本；
   - 纯函数输出 HTML 字符串，由调用方负责事件委托（data-act="picker-toggle"）。
   ========================================================================== */

export const PICK_STYLE_KEY = 'physics-bank-v2.paper.detailStyle.v1';

export function pickStylePref() {
  try { return localStorage.getItem(PICK_STYLE_KEY) === 'simple' ? 'simple' : 'full'; } catch { return 'full'; }
}

export function savePickStylePref(style) {
  try { localStorage.setItem(PICK_STYLE_KEY, style === 'simple' ? 'simple' : 'full'); } catch { /* ignore */ }
}

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const renderer = () => window.__pbQuestionRender || null;

/** 简化列表行：勾选框 + 序号 + 摘要 + 题型 / 有答案 / 题号 / 来源。 */
export function pickSimpleRowHtml(item, { selected = false, no = '', texts = {} } = {}) {
  const r = renderer();
  const id = esc(item?.id || '');
  const type = String(item?.type || '').trim();
  const title = esc(r ? r.shortOf(item) : (item?.excerpt || item?.title || item?.id || ''));
  const full = esc(String(item?.excerpt || item?.title || item?.id || '').replace(/\s+/g, ' ').trim());
  const hasAns = r ? r.hasAnswer(item, texts) : false;
  return `<label class="pg-simple-item exam-pick-row${selected ? ' is-on' : ''}">
    <input type="checkbox" class="exam-pick-check" data-act="picker-toggle" data-id="${id}"${selected ? ' checked' : ''} aria-label="选择 ${id}">
    <span class="pg-simple-seq">${esc(String(no ?? ''))}</span>
    <span class="pg-simple-main">
      <div class="pg-simple-title" title="${full}">${title}</div>
      <div class="pg-simple-sub">${type ? `<span class="tag tag--type">${esc(type)}</span>` : ''}<span class="pg-simple-answer ${hasAns ? 'is-yes' : 'is-no'}">${hasAns ? '有答案' : '无答案'}</span><span class="pg-simple-id">${id}</span>${item?.source ? `<span class="pg-simple-source">${esc(item.source)}</span>` : ''}</div>
    </span>
  </label>`;
}

/** 完整题卡：题干正文渲染（与精品卷同一渲染器），整卡可点选。 */
export function pickFullCardHtml(item, { selected = false, texts = {} } = {}) {
  const r = renderer();
  const id = esc(item?.id || '');
  const type = String(item?.type || '').trim();
  const body = r ? r.body(item, texts) : `<div class="q-card-excerpt">${esc(item?.excerpt || '（片段为空）')}</div>`;
  return `<label class="q-card pg-pick-card exam-pick-card${selected ? ' is-on' : ''}" data-id="${id}">
    <div class="q-card-main">
      <div class="q-card-head">
        <input type="checkbox" class="exam-pick-check" data-act="picker-toggle" data-id="${id}"${selected ? ' checked' : ''} aria-label="选择 ${id}">
        <span class="q-card-id">${id}</span>
        ${r ? r.typeChip(item) : (type ? `<span class="tag tag--neutral">${esc(type)}</span>` : '')}
        <span class="q-card-actions"><span class="exam-pick-flag">${selected ? '已选' : '选择'}</span></span>
      </div>
      ${r ? r.meta(item, texts) : ''}
      ${body}
      ${item?.source ? `<div class="q-card-source">来源：${esc(item.source)}</div>` : ''}
    </div>
  </label>`;
}
