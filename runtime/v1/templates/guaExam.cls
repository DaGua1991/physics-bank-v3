\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{guaExam}[2026/03/21 V2.0 DaGua Exam Class]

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

% ———————————————— 免费商用字体配置（Mac 零路径版） ———————————————— %
% 1. 正文宋体：思源宋体（直接用字体册注册名，不用写路径）
\setCJKmainfont{Source Han Serif SC}[
UprightFont = *-Regular,
BoldFont    = *-Bold,
ItalicFont  = *-Regular,
BoldItalicFont = *-Bold
]

% 2. 标题黑体：思源黑体 CN（用 PostScript 名称，强制指定字体文件）
\setCJKsansfont{Source Han Sans CN}[
UprightFont = *-Regular,
BoldFont    = *-Bold
]

% 3. 注释/例题楷体：霞鹜文楷
\setCJKfamilyfont{kai}{LXGW WenKai}[
UprightFont = *-Regular,
BoldFont    = *-Medium
]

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
	paragraph/format     = \heiti \color{djycyan},
}


%% ---------------- 2. 页面布局 (Geometry) ----------------
%% 试卷通常需要特定的边距，这是“骨架”的一部分
%\RequirePackage{geometry}
%\geometry{outer=1.0cm,inner=1.0cm,top=2cm,headheight=1.5cm,headsep=0.2cm,bottom=2cm}
%\linespread{1.5}%设置行距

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
	headheight=1.3cm,
	headsep=0.2cm,
	bottom=1.5cm
}
\linespread{1.5} % 正常行距
\fi

% 全局变量用于存储当前试卷标题，供页眉使用
\newcommand{\examtitlestr}{}
\newcounter{exam} % 试卷计数器

% ---------------- 3. 重定义 \maketitle 以适配试卷头 ----------------
\makeatletter
\renewcommand{\maketitle}{
	% --- A. 强制换页并重置页码 ---
	\newpage
	\pagestyle{exam}          % 应用试卷页眉风格
	\pagenumbering{arabic}    % 设置为阿拉伯数字
	\setcounter{page}{1}      % 页码重置为 1

	% --- B. 更新全局标题变量 (用于页眉) ---
	% 获取 \title 的内容。注意：如果 \title 包含复杂命令，可能需要额外处理，通常直接赋值即可
	\renewcommand{\examtitlestr}{\@title}

	% --- C. 处理计数器与目录 ---
	\refstepcounter{exam}     % 试卷计数 +1
	% 将试卷标题加入目录 (层级设为 chapter 以便在 book/report 类或模拟章节中显示)
	% 注意：ctexart 默认没有 chapter，这里用 section 层级可能更合适，或者保持 chapter 取决于你的 tocdepth
	\addcontentsline{toc}{section}{\examtitlestr}
	\setcounter{tocdepth}{1}  % 确保目录显示到节

	% --- D. 排版试卷头内容 ---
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
	\end{tikzpicture}
	\begin{center}
		% 主标题 (来自 \title{...})
		{\zihao{3} \@title}\\
		\vspace{1.5em}

		% 科目标识 (来自 \author{...}；导出时写入「物理」)
		{\zihao{2} \heiti\bfseries \@author}\\
		\vspace{0.5em}

		% 试卷信息行 (来自 \date{...}：考试时间/时长文本，或学校、姓名等；为空时省略整行)
		\ifx\@date\@empty\else
		{\kaishu（\@date）}
		\fi
	\end{center}
	\vspace{1em}

	% 注意事项
	\noindent{\bfseries 注意事项：}
	\begin{enumerate}[label=\arabic*., leftmargin=*, itemsep=2pt, topsep=4pt]
		\item 答卷前，考生务必将自己的姓名、准考证号填写在答题卡上。
		\item 回答选择题时，选出每小题答案后，用铅笔把答题卡上对应题目的答案标号涂黑。如需改动，用橡皮擦干净后，再选涂其它答案标号。回答非选择题时，将答案写在答题卡上，写在本试卷上无效。
		\item 考试结束后，将本试卷和答题卡一并交回。
	\end{enumerate}

	% 清除标题标记，防止后续干扰
	\global\let\thanks\relax
	\global\let\title\relax
	\global\let\author\relax
	\global\let\date\relax
}
\makeatother

%\AtBeginDocument{
%
%	\maketitle
%
%	}

% ---------------- 4. 重定义 \section 以适配大题题干 ----------------
% 1. 定义依赖关系：当 exam 计数器增加时，examsec 清零
% 注意：确保你的文档中有一个名为 'exam' 的计数器 (如 \newcounter{exam})
\newcounter{examsec}[exam]
% 2. 重定义 \section
\makeatletter
\renewcommand{\section}{
	\@ifstar{\section@star}{\section@nostar}
}
% 处理带星号版本 \section*{标题} (不编号，不进目录)
\newcommand{\section@star}[1]{
	\par\vspace{0.5em}
	\begin{enumerate}[labelwidth=1.5em,labelsep=0.2em,
		itemindent=1.7em,leftmargin=0pt,
		label={}, % 星号版本不显示编号
		align=left]\heiti
		\item #1
	\end{enumerate}
}
% 处理正常版本 \section{标题} (编号，进目录)
\newcommand{\section@nostar}[1]{
	% A. 步进计数器 (生成新的编号)
	\refstepcounter{examsec}
	% B. 写入目录 (手动构建目录项)
	% 格式：编号、标题、页码
	\addcontentsline{toc}{section}{\protect\numberline{\zhnum{examsec}、}#1}
	% C. 渲染标题样式 (复用你的逻辑)
	\par\vspace{0.5em}
	\begin{enumerate}[labelwidth=1.5em,labelsep=0.2em,
		itemindent=1.7em,leftmargin=0pt,
		label={\zhnum{examsec}、}, % 显示编号
		align=left]\heiti
		\item #1
	\end{enumerate}
	% D. 重置段落间距 (可选，防止后续正文贴太紧)
	\noindent\ignorespaces
}
\makeatother


% ---------------- 5. 页眉页脚 (Fancyhdr) ----------------
% 定义试卷特有的页眉风格（如：密封线内不要答题）
\RequirePackage{fancyhdr,lastpage}
\pagestyle{fancy}
\fancyhf{}
%设置exam页面样式
\fancypagestyle{exam}{
	\fancyhf{}%清空页眉页脚样式
	\fancyfoot[C]{\small \examtitlestr $ \cdot $ {\bf 物理}$ \cdot $ 试卷第 \thepage 页（共 \pageref{LastPage} 页）}
	\renewcommand{\headrulewidth}{0.0pt}

	\ifmobilemode
		\fancyfoot[C]{\includegraphics[width=4.5cm]{2026_04_26_09_46_35.png} \\[0.2cm]
			\small \examtitlestr $ \cdot $ {\bf 物理}$ \cdot $ 试卷第 \thepage 页（共 \pageref{LastPage} 页）}
		\renewcommand{\headrulewidth}{0.0pt}
	\renewcommand{\headrule}{}%重定义页眉横线样式
	\else
		\fancyfoot[C]{\small \examtitlestr $ \cdot $ {\bf 物理}$ \cdot $ 试卷第 \thepage 页（共 \pageref{LastPage} 页）}
		\renewcommand{\headrulewidth}{0.0pt}
	\fi
}