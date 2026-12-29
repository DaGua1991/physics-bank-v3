window.__ModuleLoader__.load({
	id: "dsh-physics-bank-v2",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		// —— 本地模块表：只有插件自己的 ./xxx.cjs 走这里，其余交给平台 require ——
		const __factories = new Map();
		const __instances = new Map();
		const __define = (id, factory) => { __factories.set(id, factory); };
		const __localRequire = (id) => {
			if (!__factories.has(id)) return require(id);
			if (!__instances.has(id)) {
				const instance = { exports: {} };
				__instances.set(id, instance);
				__factories.get(id)(instance, instance.exports, __localRequire);
			}
			return __instances.get(id).exports;
		};

		__define("./icons.cjs", (module, exports, require) => {
			'use strict';
			/** 左侧栏图标（一个"书"的简笔 SVG）。 */
			const React = require('react');

			function BankV2Icon() {
			    return React.createElement('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
			        React.createElement('path', { d: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z' }),
			        React.createElement('path', { d: 'M4 5.5v15' }),
			        React.createElement('path', { d: 'M8 7h8M8 10.5h6' }));
			}

			exports.BankV2Icon = BankV2Icon;
		});

		__define("./frame.cjs", (module, exports, require) => {
			'use strict';
			/** 主区整页：同源 iframe 承载 v2 页面（与 Dagua 工作台同一做法）。 */
			const React = require('react');

			function BankV2Frame(props) {
			    const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : '';
			    const src = sessionId === ''
			        ? '/physics-bank-v2/'
			        : `/physics-bank-v2/?sessionId=${encodeURIComponent(sessionId)}`;
			    return React.createElement('div', {
			        style: { position: 'relative', display: 'flex', flex: '1 1 auto', width: '100%', height: '100%', minWidth: 0, minHeight: 0, overflow: 'hidden', background: '#070d14' }
			    }, React.createElement('iframe', {
			        key: sessionId === '' ? 'no-session' : sessionId,
			        src,
			        title: '物理题库 v2',
			        allow: 'clipboard-read; clipboard-write',
			        style: { display: 'block', flex: '1 1 auto', width: '100%', height: '100%', border: '0', background: '#070d14' }
			    }));
			}

			exports.BankV2Frame = BankV2Frame;
		});

		__define("./apply.cjs", (module, exports, require) => {
			'use strict';
			/**
			 * 物理题库 v2 —— 浏览器侧入口。
			 *
			 *   1. 左侧栏图标（`sidebar.panellist`）：点一下在主区以整页形式打开；
			 *   2. 主区整页（`main`）：同源 iframe 承载 /physics-bank-v2/。
			 *
			 * 与 dsh-dagua-workbench 完全同一套接入方式（它就是"照工作台的样子"）。
			 */
			const { BankV2Frame } = require('./frame.cjs');
			const { BankV2Icon } = require('./icons.cjs');

			const PACKAGE_NAME = 'dsh-physics-bank-v2';
			const PANEL_ID = 'physics-bank-v2';
			const TITLE = '物理题库 v2';
			const ORDER = 6;

			const inject = ['slots'];

			function apply(ctx) {
			    ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
			        name: 'sidebar.panellist',
			        id: PANEL_ID,
			        order: ORDER,
			        label: () => TITLE
			    }, BankV2Icon)), 'physics-bank-v2: sidebar entry');

			    ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
			        name: 'main',
			        key: PANEL_ID
			    }, BankV2Frame)), 'physics-bank-v2: main panel');
			}

			exports.PACKAGE_NAME = PACKAGE_NAME;
			exports.PANEL_ID = PANEL_ID;
			exports.TITLE = TITLE;
			exports.apply = apply;
			exports.inject = inject;
		});

		const entry = __localRequire("./apply.cjs");
		exports.apply = entry.apply;
		exports.inject = entry.inject;
		exports.PACKAGE_NAME = entry.PACKAGE_NAME;
		exports.PANEL_ID = entry.PANEL_ID;
		exports.TITLE = entry.TITLE;
		return module.exports;
	}
});
