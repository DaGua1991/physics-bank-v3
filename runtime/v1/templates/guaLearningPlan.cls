\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{guaLearningPlan}[2026/03/21 V2.0 DaGua Learning Plan Class]

% ---------------- 1. 基础设置与选项处理 ----------------
% 默认设置为 false (不输出答案)
\newif\ifprintanswer 							%显示答案控制变量
\printanswerfalse								%默认不显示答案
\DeclareOption{printanswer}{\printanswertrue} 	%显示答案

\newif\ifmobilemode        % 手机模式开关
\mobilemodefalse           % 默认关闭（正常B5纸张）
\DeclareOption{mobile}{\mobilemodetrue}  % 启用手机模式

\DeclareOption*{\PassOptionsToClass{\CurrentOption}{ctexart}}
\ProcessOptions\relax

% 加载基础类 (使用 ctexart 以支持中文)
\LoadClass[b5paper,10pt,twoside]{ctexart}

\ifprintanswer
\RequirePackage[printanswer]{guaStyles}
\else
\RequirePackage{guaStyles}
\fi

% 学案栏目标题：\lanmu 含义等同 \djylanmu（无编号）；旧版 guaStyles.sty 未定义时在此兜底
\providecommand{\lanmu}{\djylanmu}

%%——————————————————————————CTex设置——————————————————————————%
%\ctexset{space=auto}
%\ctexset{autoindent=true}
%% 空心句号自动转化为实心句点
%\defaultfontfeatures{Mapping=fullwidth-stop}
%% 开明标点制，全文宋体标点，数学模式中直接输入中文，避免孤字成行
%\xeCJKsetup{PunctStyle=kaiming,PunctFamily=zhsong,CJKmath,CheckSingle}

% ———————————————— 免费商用字体配置（Mac 零路径版） ———————————————— %
% 1. 正文宋体：思源宋体（直接用字体册注册名，不用写路径）
\IfFontExistsTF{Source Han Serif SC-Regular}{%
\setCJKmainfont{Source Han Serif SC}[
UprightFont = *-Regular,
BoldFont    = *-Bold,
ItalicFont  = *-Regular,
BoldItalicFont = *-Bold
]
}{%
% 注意：这里**不能**用 \IfFontExistsTF{SimSun} 兜底 —— 在只有 Fandol 的 TeX Live 上
% fontconfig 会把 SimSun 解析成别名（判定为真），真正 \setCJKmainfont 时却"can't find file"，
% 于是 Emergency stop。云端/CI 一律用 Fandol（TeX Live 必带）；Windows 想看宋体，自己加一行即可。
\setCJKmainfont{FandolSong-Regular}%
}

% 2. 标题黑体：思源黑体 CN（用 PostScript 名称，强制指定字体文件）
\IfFontExistsTF{Source Han Sans CN-Regular}{%
\setCJKsansfont{Source Han Sans CN}[
UprightFont = *-Regular,
BoldFont    = *-Bold
]
}{%
\setCJKsansfont{FandolHei-Regular}% 同上：不用 SimHei 兜底（会被误判）
}

% 3. 注释/例题楷体：霞鹜文楷
\IfFontExistsTF{LXGW WenKai-Regular}{%
\setCJKfamilyfont{kai}{LXGW WenKai}[
UprightFont = *-Regular,
BoldFont    = *-Medium
]
}{%
\setCJKfamilyfont{kai}{FandolKai-Regular}% 同上：不用 KaiTi 兜底（云端会被误判）
}

% 定义常用字体命令
\renewcommand{\songti}{\rmfamily}
\renewcommand{\heiti}{\sffamily}
\renewcommand{\kaishu}{\CJKfamily{kai}}

% 标点设置（和之前一致，不改动）
\xeCJKsetup{
	PunctStyle = kaiming,
	PunctFamily = zhsong,
	CJKmath = true,
	CheckSingle = true
}
\defaultfontfeatures{Mapping=fullwidth-stop}

% --------------------------
% 所有标题统一设置为：黑体 + 加粗
% --------------------------
\ctexset{
	section/format       = \centering \Large \heiti \color{djycyan},
	subsection/format    = \large \heiti \color{djycyan},
	subsubsection/format = \normalsize \heiti \color{djycyan},
}

% ---------------- paragraph命令后强制换行
% 强制 \paragraph 独占一行，正文从新行开始
\RequirePackage{titlesec}
\titleformat{\paragraph}[block]{\normalfont\normalsize\bfseries\color{djycyan}}{}{0pt}{}
\titlespacing*{\paragraph}{0pt}{3.25ex plus 1ex minus .2ex}{1.0ex plus .1ex}

% ---------------- 2. 页面布局 (Geometry) ----------------
% 试卷通常需要特定的边距，这是“骨架”的一部分
\RequirePackage{geometry}
% ====================== 纸张尺寸：正常 / 手机模式 自动切换/同时设置手机模式的渐变背景色 ======================
\ifmobilemode
% 手机竖屏尺寸（9:16，10pt字体最舒服）
\geometry{
	paperwidth=10cm,
	paperheight=22cm,
	outer=0.5cm,
	inner=0.5cm,
	top=1.5cm,
	headheight=1.5cm,
	headsep=0.2cm,
	bottom=3.0cm
}
\linespread{1.3} % 手机行间距稍紧凑更美观

% 高级护眼渐变：纯白 → 极淡护眼绿（垂直从上到下）
% 定义护眼渐变背景：垂直白色→淡绿，全屏无白边
\AddToHook{shipout/background}{
	\begin{tikzpicture}[remember picture,overlay]
		\fill[
		top color=djycyan!5,
		bottom color=green!10
		]
		(current page.south west) rectangle (current page.north east);
	\end{tikzpicture}
}

\else
% 正常 B5 试卷模式
\geometry{
	outer=1.0cm,
	inner=1.0cm,
	top=1.5cm,
	headheight=1.5cm,
	headsep=0.2cm,
	bottom=1.5cm
}
\linespread{1.5} % 正常行距
\fi
\setlength{\columnsep}{1.0em}% 设置栏间距为 2 厘米 (默认通常是 35pt 左右)



% 全局变量用于存储当前练习卷标题，供页眉使用
\newcommand{\ExerciseTitleStr}{}
\newcounter{exerc} % 练习计数器

% ---------------- 3. 重定义 \maketitle 以适配试卷头 ----------------
\makeatletter
%\renewcommand{\maketitle}{
%	% --- A. 强制换页并重置页码 ---
%	\newpage
%	\pagestyle{exercise}          % 应用练习页眉风格
%	\pagenumbering{arabic}    % 设置为阿拉伯数字
%	\setcounter{page}{1}      % 页码重置为 1
%
%	% --- B. 更新全局标题变量 (用于页眉) ---
%	% 获取 \title 的内容。注意：如果 \title 包含复杂命令，可能需要额外处理，通常直接赋值即可
%	\renewcommand{\ExerciseTitleStr}{\@title}
%
%	% --- C. 处理计数器与目录 ---
%	\refstepcounter{exerc}     % 试卷计数 +1
%	% 将练习标题加入目录 (层级设为 chapter 以便在 book/report 类或模拟章节中显示)
%	% 注意：ctexart 默认没有 chapter，这里用 section 层级可能更合适，或者保持 chapter 取决于你的 tocdepth
%	\addcontentsline{toc}{section}{\ExerciseTitleStr}
%	\setcounter{tocdepth}{1}  % 确保目录显示到节
%
%
%	% --- D. 排版练习卷头内容 ---
%	\vspace*{0.5em}
%	\begin{center}
%		% 主标题 (来自 \title{...})
%		{\zihao{3} \heiti\bfseries \@title}\\
%		\vspace{1.0em}
%		\kaishu 姓名：\hspace{8em}日期：\hspace{4em}年 \hspace{2em} 月 \hspace{2em}日 \\
%
%		\noindent\tikz{\draw (0,0)--++(\textwidth,0);\draw [line width=1.5pt] (0,-2pt) --++ (\textwidth,0);}
%%		\vspace{0.5em}
%	\end{center}
%
%	% 清除标题标记，防止后续干扰
%	\global\let\thanks\relax
%	\global\let\title\relax
%	\global\let\author\relax
%	\global\let\date\relax
%}

\renewcommand{\maketitle}{
	% --- A. 强制换页并重置页码 ---
	\newpage
	\pagestyle{exercise}          % 应用练习页眉风格
	\pagenumbering{arabic}    % 设置为阿拉伯数字
	\setcounter{page}{1}      % 页码重置为 1

	% --- B. 更新全局标题变量 (用于页眉) ---
	% 获取 \title 的内容。注意：如果 \title 包含复杂命令，可能需要额外处理，通常直接赋值即可
	\renewcommand{\ExerciseTitleStr}{\@title}

	% --- C. 处理计数器与目录 ---
	\refstepcounter{exerc}     % 试卷计数 +1
	% 将练习标题加入目录 (层级设为 chapter 以便在 book/report 类或模拟章节中显示)
	% 注意：ctexart 默认没有 chapter，这里用 section 层级可能更合适，或者保持 chapter 取决于你的 tocdepth
	\addcontentsline{toc}{section}{\ExerciseTitleStr}
	\setcounter{tocdepth}{1}  % 确保目录显示到节

	% --- D. 排版练习卷头内容 ---
	\begin{tikzpicture}[remember picture, overlay]
		% 1. 左上角添加“大瓜物理”标识（带放大镜图标）
		\node[
		anchor=north east,
		draw=uigreen,
		text=white,
		rounded corners=4pt,
		inner xsep=10pt, inner ysep=4pt
		] at (current page.north east) [xshift=-0.25cm, yshift=-0.25cm] {
			\includegraphics[width=4.0cm]{2026_04_30_17_10_02.png}
		};
		% ========== 2. 页面正中央：大标题（蓝色、加粗、固定） ==========
		\node[
		anchor=center,
		font=\zihao{3}\heiti\bfseries,
		align=center
		] at (current page.north) [yshift=-23mm] {
			\@title
		};
		% ========== 3. 标题下方：姓名 日期 固定定位 ==========
		\node[
		anchor=center,
		font=\kaishu
		] at (current page.north) [yshift=-35mm] {
			姓名：\hspace{2cm} 日期：\hspace{1cm} 年 \quad 月 \quad 日
		};
		% ========== 4. 底部双横线（固定位置） ==========
		\coordinate (line left) at ([xshift=5mm,yshift=-42mm]current page.north west);
		\coordinate (line right) at ([xshift=-5mm,yshift=-42mm]current page.north east);
		\draw (line left) -- (line right);
		\draw[line width=1.5pt] ([yshift=-2pt]line left) -- ([yshift=-2pt]line right);

	\end{tikzpicture}
	% 清除标题标记，防止后续干扰
	\global\let\thanks\relax
	\global\let\title\relax
	\global\let\author\relax
	\global\let\date\relax

	\vspace*{2.3cm}
}

\makeatother

%\newif\ifexamcolsopen % 定义一个开关，记录双栏是否已开启
%\AtBeginDocument{
%
%	\maketitle
%	% 自动开启双栏
%	% 使用 \raggedcolumns 防止最后一列文字被强行拉伸
%
%	\begin{multicols*}{2}[\raggedcolumns]
%		\examcolsopentrue % 标记双栏已开启
%	}
%
%\AtEndDocument{
%	\ifexamcolsopen
%		\end{multicols*}
%	\fi
%}

% ---------------- 5. 页眉页脚 (Fancyhdr) ----------------
% 定义练习特有的页眉风格（如：密封线内不要答题）
\RequirePackage{fancyhdr,lastpage}
\pagestyle{fancy}
\fancyhf{}
% exercise页
\fancypagestyle{exercise}{
	\fancyhf{}
	\ifmobilemode
		\fancyfoot[C]{
			\includegraphics[width=4.5cm]{2026_04_26_09_46_35.png} \\[0.2cm]
			\kaishu \ExerciseTitleStr $\cdot $ 第~\thepage~页（共~\pageref{LastPage}~页）}
		\renewcommand{\headrule}{}%重定义页眉横线样式
	\else
		\fancyfoot[C]{\kaishu \ExerciseTitleStr $\cdot $ 第~\thepage~页（共~\pageref{LastPage}~页）}
		\renewcommand{\headrule}{}%重定义页眉横线样式
	\fi

}

