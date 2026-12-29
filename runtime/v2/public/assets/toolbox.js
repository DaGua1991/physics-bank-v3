/**
 * 题库 v3 工具箱清单（统一接口 v1）。
 * 页面上的工具卡片可以按这份清单渲染；具体实现仍由各工具自己的弹窗承担。
 */
window.PhysicsToolbox = [
  { id: 'image-draft', title: '图片转草稿', description: '完整题目截图 → OCR → 单位整理 → 拆题 → 草稿', icon: 'i-image', kind: 'internal', entry: '#image-draft', status: 'ready', capabilities: ['image', 'ocr', 'draft'] },
  { id: 'docx-images', title: 'docx 提图', description: '从 Word 正文提图，按显示宽度输出，排除公式预览', icon: 'i-doc', kind: 'internal', entry: '#quick-tool/docx', status: 'ready', capabilities: ['docx', 'image', 'width'] },
  { id: 'latex-columns', title: 'LaTeX 分栏', description: '空行分隔两段，生成 minipage 分栏', icon: 'i-grid', kind: 'internal', entry: '#quick-tool/columns', status: 'ready', capabilities: ['tex', 'minipage'] },
  { id: 'format-clean', title: '格式清洗', description: 'qwen3:1.7b 物理量、单位和公式规范化', icon: 'i-wand', kind: 'internal', entry: '#quick-tool/format', status: 'ready', capabilities: ['text', 'units', 'polish'] },
  { id: 'pdf-images', title: 'PDF → 高清图', description: 'Ghostscript 逐页渲染 PDF', icon: 'i-image', kind: 'internal', entry: '#quick-tool/pdf', status: 'ready', capabilities: ['pdf', 'png', 'render'] }
];
