/* 题卡里的 TikZ：<tikz-figure data-code="base64"> → 后端编译成 PNG → <img>。 */
(function () {
  const API = '/physics-bank-v2/tikz/render';
  const cache = new Map();

  function decode(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder().decode(bytes);
  }

  function render(code) {
    if (cache.has(code)) return cache.get(code);
    const task = fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code })
    }).then(async (response) => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error || `HTTP ${response.status}`);
      return data;
    }).catch((error) => {
      cache.delete(code);
      throw error;
    });
    cache.set(code, task);
    return task;
  }

  class TikzFigure extends HTMLElement {
    connectedCallback() {
      if (this.dataset.state) return;
      this.dataset.state = 'loading';
      this.classList.add('tikz-figure');
      const base64 = this.dataset.code || '';
      let code = '';
      try { code = decode(base64); } catch { this.fail('TikZ 代码读取失败'); return; }
      this.textContent = 'TikZ 编译中…';
      render(code).then((data) => {
        const img = document.createElement('img');
        img.alt = 'TikZ 图';
        if (data.cssWidth > 0) img.style.width = `${data.cssWidth}px`;
        if (data.cssHeight > 0) img.style.height = `${data.cssHeight}px`;
        const done = () => { this.replaceChildren(img); this.dataset.state = 'done'; };
        // onload 必须在 src 之前挂：缓存命中的图可能同步完成，之后挂回调就永远不触发。
        img.onerror = () => this.fail('TikZ 图片加载失败');
        img.onload = done;
        img.src = data.url;
        if (img.complete && img.naturalWidth > 0) done();
      }).catch((error) => this.fail(String(error?.message ?? error)));
    }

    fail(message) {
      this.dataset.state = 'error';
      this.classList.add('is-error');
      const span = document.createElement('span');
      span.className = 'tikz-error';
      span.title = message;
      span.textContent = 'TikZ 图未生成';
      this.replaceChildren(span);
    }
  }

  if (!customElements.get('tikz-figure')) customElements.define('tikz-figure', TikzFigure);
})();
