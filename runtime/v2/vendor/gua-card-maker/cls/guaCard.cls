%% guaCard.cls —— 一题一卡（竞赛计算题专用）
%% 2026/11/16  v0.12
%%
%% v0.12  加样板卡钩子 \CardIDSample / \CardSelfSample（在指定格里画墨，用于造带标准答案的
%%        扫描件验证识别链路）；补一句硬约束：本类只支持一卡一 tex。
%%
%% v0.11 图片宽度改为「跟随当前 \linewidth」：每次插图算 min(0.72×\linewidth, \CardImgMaxW)。
%%       原先 \CardImgMaxW 在类加载时定死 135mm，minipage(0.45\linewidth) 内不变窄，
%%       两张 87mm 图并排互压 1mm（12.2pt overfull，PHY-2026-3497 实测）。
%%       另：mode 判定改为「题面跨页优先」，修 multipage 被误标 same。
%% v0.10 CardMinAnswer 90→30mm：题面页**只要底部还剩 3cm（≈3 行）就画答区**，
%%       不再整块留白推给追加页；同时把自评条门槛改成「扣掉自评条后仍有 3 行」，
%%       免得 26mm 的窄答区里再塞 12mm 自评条只剩 9mm 可写。
%% v0.9  自评框 4.6×2.0 → 5mm 见方 + 标题加「涂黑一项」；二维码版本 KC2→KC3；
%%       CardMinAnswer 60→90mm（实物反馈：56mm 同页答区挤着写，整页追加页全空）
%% v0.8  撤回"重定义 djyproblem"，改钉 prob 计数器（与学案排版逐位一致）
%% 设计要点
%%   1. 继承 guaLearningPlan（gua 字体 / 配色 / djyproblem 环境），只把 geometry 换成 A4 + 窄边距
%%   2. 卡头与答题页续页条放进「页眉」，正文流式排版：
%%        · 正文区固定从 62mm 开始，题面自然分页时每页自动带续页条
%%        · 二维码长在条内，永远不会压到正文
%%        · 页眉宽度必须显式设成 \textwidth（B5 版心遗留的 \headwidth 不会自动跟 A4 变）
%%   3. 答区判定按「半页规则」：题面排完后剩余 ≥ 半页就不再另加答题页，
%%      不足半页才追加一整页；剩余 ≥ CardMinAnswer 时同页也画一块
%%   4. 四角定位块（3 方 1 圆）——扫描端先认块再按卡坐标系还原几何，
%%      纸多大、缩放到多少、用什么 dpi 都不用预先知道
%%   5. 每页二维码 = 本页答题区在卡坐标系下的矩形（mm，整数）
%%   6. 卡头右侧：学号填涂区（0-9 × 9 位全号，53mm）+ 二维码
%%   7. 答题区下方 12mm 自评条（四档扁涂点，与学号格同尺寸），贴版心底、画在矩形之外
%%
\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{guaCard}[2026/11/16 v0.12 DaGua one-question-one-card class]

\DeclareOption*{\PassOptionsToClass{\CurrentOption}{guaLearningPlan}}
\ProcessOptions\relax

% guaStyles.sty 内部已 \RequirePackage{adjustbox}（无选项）。
% 我们要用 export 选项让 \includegraphics 支持 max width，必须在类加载前把选项传进去，
% 否则报 Option clash，export 失效、图片尺寸限制被忽略。
\PassOptionsToPackage{export}{adjustbox}

\LoadClass{guaLearningPlan}

% ---------------------------------------------------------------------
% 题号：djyproblem **原样保留 gua 学案的定义**（\refstepcounter{prob} +
% enumerate 悬挂 1em、题号 \bf、二级 enumerate 出 (1)(2)…）。
% 卡与学案必须逐位一致，所以一个字都不改，只把计数器钉到本卡题号：
%   每张卡独立编译，prob 永远从 1 开始，第 3 张卡会顶着「1.」出门；
%   而 \gcard@measure 量高时还会先跑一遍正文（再自增一次）。
%   ⇒ 量高前、正式排版前各钉一次 \setcounter{prob}{no-1}。
% （曾用 renewenvironment 把 djyproblem 改成零缩进无编号，导致卡面小问
%   退化成一级「1. 2. 3.」且整体齐左 —— 2026-11-16 撤回。）

\RequirePackage{qrcode}
\RequirePackage{array}
\RequirePackage{lastpage}
\RequirePackage{tikz}

\makeatletter

% ---------------------------------------------------------------------
% 0. 页面几何：A4 + 窄边距
%    纸 210×297；四角定位块中心距纸边 13mm（占 9.5~16.5mm）
%    左右只留 11mm —— 定位块不挡正文，版心可以一路铺到 11mm
%    上 20mm（卡头顶距上排定位块底 3.5mm）+ 页眉带 38mm + 间距 4mm → 正文顶 62mm
%    正文 188mm × 215mm（B5 学案 156×220：A4 宽 32mm、高略矮）
% ---------------------------------------------------------------------
\newlength{\CardLeftMargin}   \setlength{\CardLeftMargin}{11mm}
\newlength{\CardRightMargin}  \setlength{\CardRightMargin}{11mm}
\newlength{\CardTopMargin}    \setlength{\CardTopMargin}{20mm}
\newlength{\CardBottomMargin} \setlength{\CardBottomMargin}{20mm}
\newlength{\CardHeadHeight}   \setlength{\CardHeadHeight}{36mm}
\def\CardHeadHeightMM{36}
\newlength{\CardGap}          \setlength{\CardGap}{4mm}
\newlength{\CardHeadBox}      % fancyhdr 的 \headheight（= 卡头 36 + 线宽余量）
\setlength{\CardHeadBox}{38mm}
\newlength{\CardBodyTop}      % 正文顶距纸面 = 上边距 + 页眉盒 + 间距
\setlength{\CardBodyTop}{\dimexpr\CardTopMargin+\CardHeadBox+\CardGap\relax}

\geometry{
	paperwidth=210mm, paperheight=297mm,
	left=\CardLeftMargin, right=\CardRightMargin,
	top=\CardBodyTop, bottom=\CardBottomMargin,
	headheight=\CardHeadBox, headsep=\CardGap, footskip=9mm,
	marginparwidth=5mm, marginparsep=2mm
}

% ---------------------------------------------------------------------
% 1. 卡片参数（键值）
% ---------------------------------------------------------------------
% 一律用 \def（非 \long）定义：这样空值时 \ifx 才能与 \empty 判等，
% \newcommand 生成的是 \long 宏，\ifx\empty 永远为假（分值/时间判空会失灵）
\def\gcard@id{}
\def\gcard@no{}
\def\gcard@source{}
\def\gcard@points{}
\def\gcard@minutes{}
\def\gcard@type{计算题}
\def\gcard@stage{}

\define@key{gcard}{id}{\def\gcard@id{#1}}
\define@key{gcard}{no}{\def\gcard@no{#1}}
\define@key{gcard}{source}{\def\gcard@source{#1}}
\define@key{gcard}{points}{\def\gcard@points{#1}}
\define@key{gcard}{minutes}{\def\gcard@minutes{#1}}
\define@key{gcard}{type}{\def\gcard@type{#1}}
\define@key{gcard}{stage}{\def\gcard@stage{#1}}

\newcommand{\CardSetup}[1]{\setkeys{gcard}{#1}}

% ---------------------------------------------------------------------
% 2. 尺寸参数
% ---------------------------------------------------------------------
\newlength{\CardMinAnswer}   % 同页画答区的最低剩余高度（不足就不画，整页另起）
% 2026-11-16 D35：90 → 30。题面页底部只要有 3cm（≈3 行）就画答区 ——
% 实际批里 4334 剩 76mm 却整块留白推给追加页，学生看到就是一页白纸。
% 30mm 扣掉 CardGap(4) 与 CardSafe(4) 后净答区 ≥22mm，够写 2~3 行。
\setlength{\CardMinAnswer}{30mm}
% 自评条只在「扣掉自评条后仍剩 ≥3 行」时才放（12mm 条 + 5mm 空隙会吃掉 17mm）
\newlength{\CardMinSelfAns}
\setlength{\CardMinSelfAns}{27mm}   % = 3 × CardLineStep(9mm)，\AtBeginDocument 处按实际行距重设
\newlength{\CardHalfPage}    % 半页阈值：剩余 ≥ 此值 → 不追加答题页
\setlength{\CardHalfPage}{107.5mm}   % 正文 215mm 的一半；\AtBeginDocument 精确重设
\newlength{\CardSafe}        % 底部安全余量
\setlength{\CardSafe}{4mm}
\newlength{\CardLineStep}    % 书写行距
\setlength{\CardLineStep}{9mm}
\newlength{\CardQRSize}
\setlength{\CardQRSize}{26mm}
\newlength{\CardContHead}     % 续页条高
\setlength{\CardContHead}{32mm}
\def\CardContHeadMM{32}
\newcount\CardAnswerPages     % 0 = 自动（半页规则）；>0 = 固定追加 N 张整页答区
\CardAnswerPages=0

% 定位块：3 实心方 + 1 实心圆（右下），圆用来唯一确定方向
\newlength{\CardMarkSize}    \setlength{\CardMarkSize}{7mm}
\newlength{\CardMarkOffsetX} \setlength{\CardMarkOffsetX}{13mm}
\newlength{\CardMarkOffsetY} \setlength{\CardMarkOffsetY}{13mm}
\def\CardMarkMM{7}

\newlength{\gcard@ansht}
\newlength{\gcard@bodyht}
\newlength{\gcard@restspace}
\newlength{\gcard@sideans}   % 同页答区高度（整页答区会覆盖 \gcard@ansht，单独存一份供报告）
\newlength{\gcard@freebody}
\newlength{\gcard@ansansht}  % 答题矩形净高 = 答区总高 − 自评条
\newlength{\gcard@seldrop}   % 自评条占位（无自评条时为 0）
\newlength{\gcard@avail}    % 本行以下的可用高度（= \textheight − 当前 \pagetotal）
\newlength{\gcard@selfw}
\newlength{\gcard@selfx}
\newlength{\gcard@selfmid}
\newlength{\gcard@selfby}
\newlength{\gcard@linegap}   % 实际书写行距（矮答区按 3 等分自适应）

% 卡坐标系下的正文区边界（mm 整数，写进二维码）
\newlength{\gcard@cxmin}
\newlength{\gcard@cxmax}
\newlength{\gcard@cymin}
\newlength{\gcard@cymax}

% ---------------------------------------------------------------------
% 3. 卡坐标系：原点 = 左上定位块中心；x 过右上块；y 过左下块（单位 mm）
% ---------------------------------------------------------------------
% 长度 → 毫米整数（完全可展开，能直接放进 \edef / \typeout）
\ExplSyntaxOn
\cs_new:Npn \gcard_mmint:n #1
	{ \fp_eval:n { round( \dim_to_decimal_in_unit:nn {#1} {1mm} ) } }
\ExplSyntaxOff
\newcommand{\gcard@mmnum}[1]{\csname gcard_mmint:n\endcsname{#1}}

% 题库图片多数没有 widthCm 元数据，\includegraphics 裸写会按原图像素铺开，
% 在 188mm 版心下一不小心就超宽（实测 PHY-2026-3900 溢出 21mm）。
% 这里给 \includegraphics 加 max width / max height：只在超限时缩小，绝不放大
% （用 \setkeys{Gin}{width=...} 会强制宽度，把 90mm 的小图放大成 135mm、题面撑到 214mm）。
% 全库 3539 处 \includegraphics 无一带星号，故重定义不需要处理 \includegraphics*。
% \CardImgMaxW 是**绝对上限**（长度寄存器，类加载时按 0.72\linewidth 求值）。
% 但题库里 45% 的图躺在 minipage 里（0.45\linewidth），寄存器不会跟着变窄 ——
% 实测 PHY-2026-3497 两张 87mm 图并排，各超出 minipage 3mm、互相压了 1mm，报 12.2pt overfull。
% 所以每次插图都先算 min(0.72×当前\linewidth, \CardImgMaxW)，局部作用域立即生效。
\newlength{\CardImgMaxW} \setlength{\CardImgMaxW}{0.72\linewidth}
\newlength{\CardImgMaxH} \setlength{\CardImgMaxH}{0.46\textheight}
\newlength{\gcard@imgw}
\def\gcard@calcimgw{%
	\setlength{\gcard@imgw}{\dimexpr.72\linewidth\relax}%
	\ifdim\gcard@imgw>\CardImgMaxW \setlength{\gcard@imgw}{\CardImgMaxW}\fi}
\let\gcard@gincmd\includegraphics
\def\includegraphics{\@ifnextchar[{\gcard@img@opt}{\gcard@img@plain}}
\def\gcard@img@opt[#1]#2{%
	\gcard@calcimgw
	\gcard@gincmd[#1, max width=\gcard@imgw, max height=\CardImgMaxH]{#2}}
\def\gcard@img@plain#1{%
	\gcard@calcimgw
	\gcard@gincmd[max width=\gcard@imgw, max height=\CardImgMaxH]{#1}}

\AtBeginDocument{%
	% 关键：fancyhdr 的 \headwidth 是 B5 时期定下的 156mm，不会跟 geometry 自动更新
	\setlength{\headwidth}{\textwidth}%
	\setlength{\CardHalfPage}{.5\textheight}%
	\setlength{\CardMinSelfAns}{\dimexpr3\CardLineStep\relax}% 自评条门槛 = 3 行书写
	\setlength{\gcard@cxmin}{\dimexpr\CardLeftMargin-\CardMarkOffsetX\relax}%
	\setlength{\gcard@cxmax}{\dimexpr\paperwidth-\CardRightMargin-\CardMarkOffsetX\relax}%
	\setlength{\gcard@cymin}{\dimexpr\CardBodyTop-\CardMarkOffsetY\relax}%
	\setlength{\gcard@cymax}{\dimexpr\paperheight-\CardBottomMargin-\CardMarkOffsetY\relax}%
	\setlength{\gcard@freebody}{\textheight}%
	\edef\gcard@paperMM{\gcard@mmnum{\paperwidth}x\gcard@mmnum{\paperheight}}%
	\typeout{CARDGEOM paper=\gcard@paperMM\ text=\the\textwidth x\the\textheight
		\space headwidth=\the\headwidth
		\space bodytop=\gcard@mmnum{\CardBodyTop}mm
		\space rect=\gcard@mmnum{\gcard@cxmin},\gcard@mmnum{\gcard@cymin}%
			-\gcard@mmnum{\gcard@cxmax},\gcard@mmnum{\gcard@cymax}}%
}

% ---------------------------------------------------------------------
% 4. 定位块（每页四角，shipout 时画，不占版心）
% ---------------------------------------------------------------------
\newcommand{\gcard@drawfiducials}{%
	\begin{tikzpicture}[remember picture, overlay, x=1mm, y=1mm]
		\node[inner sep=0pt, minimum size=\CardMarkSize, fill=black] at
		([xshift=\CardMarkOffsetX, yshift=-\CardMarkOffsetY]current page.north west) {};
		\node[inner sep=0pt, minimum size=\CardMarkSize, fill=black] at
		([xshift=-\CardMarkOffsetX, yshift=-\CardMarkOffsetY]current page.north east) {};
		\node[inner sep=0pt, minimum size=\CardMarkSize, fill=black] at
		([xshift=\CardMarkOffsetX, yshift=\CardMarkOffsetY]current page.south west) {};
		\node[circle, inner sep=0pt, minimum size=\CardMarkSize, fill=black] at
		([xshift=-\CardMarkOffsetX, yshift=\CardMarkOffsetY]current page.south east) {};
	\end{tikzpicture}}

\AddToHook{shipout/background}{\gcard@drawfiducials}
% 页面输出后清空「本页答题区」，下一页重新登记
\AddToHook{shipout/after}{%
	\gdef\gcard@thisrect{-}%
	\gdef\gcard@pagekind{Q}%
	\gdef\gcard@selfflag{0}%
}

% ---------------------------------------------------------------------
% 5. 页眉：首页卡头 / 续页条；页脚：题号页码
%    二维码就长在条内，随页走
% ---------------------------------------------------------------------
\newcommand{\gcard@pagekind}{Q}
\newcommand{\gcard@thisrect}{-}
\newcommand{\gcard@contlabel}{答题区}

% 本页有没有自评条（1/0）。二维码末尾带上，扫描端据此裁底部 12mm。
% 用 \gdef 直接可展开，避免 \if 进不了 \edef。
\gdef\gcard@selfflag{0}

\newcommand{\gcard@qrtext}{%
	KC3|\gcard@no|\gcard@id|\thepage|\gcard@pagekind|\gcard@thisrect|\gcard@paperMM|\gcard@selfflag}

\pagestyle{fancy}
\fancyhf{}
\fancyhead[C]{%
	\ifnum\value{page}=\@ne
		\gcard@headcontent
	\else
		\gcard@contheadcontent
	\fi}
\fancyfoot[C]{\footnotesize\kaishu 第 \gcard@no 题\quad 第 \thepage 页 / 共 \pageref{LastPage} 页}
\renewcommand{\headrulewidth}{0pt}
\renewcommand{\footrulewidth}{0pt}
% 页眉宽度 = 版心宽度（不写这句，卡头会停在 B5 的 156mm）
\fancyhfoffset{0pt}

% 卡头可用宽度（mm，精确值：\headwidth 换成 pt 再除 1mm）
\newcommand{\gcard@headW}{0}
\newcommand{\gcard@hwpt}{0}
\def\gcard@calcwidth{%
	\edef\gcard@hwpt{\strip@pt\dimexpr\headwidth-1pt\relax}%
	\pgfmathsetmacro{\gcard@headW}{\gcard@hwpt/2.845274}}

% ---------------------------------------------------------------------
% 6. 学号填涂区（二维码左侧；位数列数、坐标都可调）
%    4 位 × (手写框 + 0-9 十个涂点)，占 119~139.5mm
% ---------------------------------------------------------------------
\newif\ifgcard@idgrid
\gcard@idgridtrue
\newcommand{\CardIDGridOn}{\gcard@idgridtrue}
\newcommand{\CardIDGridOff}{\gcard@idgridfalse}

% 填涂区出现范围：first = 只在本文件第 1 张卡（默认，避免每题涂一次）
%                 all   = 每张卡都印
\newif\ifgcard@idgridall
\gcard@idgridallfalse
\newcount\gcard@cardidx      % 本文件已排到第几张卡
\gcard@cardidx=\z@
\newcommand{\CardIDGridAll}{\gcard@idgridalltrue}   % 每张都印
\newcommand{\CardIDGridFirst}{\gcard@idgridallfalse}% 只第一张（默认）

% 页眉里用：判断本张卡要不要印填涂区
\newif\ifgcard@showid
\def\gcard@checkid{%
	\ifgcard@idgrid
		\ifgcard@idgridall \gcard@showidtrue \else
			\ifnum\gcard@cardidx=\@ne \gcard@showidtrue \else \gcard@showidfalse \fi
		\fi
	\else \gcard@showidfalse \fi}

\def\CardIDCols{9}          % 学号位数（9 位全号；列宽不变，区宽 53mm）
\def\CardIDRightPad{32}    % 填涂区右边界距卡头右边界（给二维码留 3mm + 26mm）
\def\CardIDLabelW{3.6}      % 行标列宽（0-9 写在这里）
\def\CardIDColW{4.6}        % 每列宽
\def\CardIDColGap{1.0}      % 列间距
% 样板卡/自测钩子：在指定格子里画墨。生产卡片留空即不涂；
% 留空状态下画出来的是空格子，学生自己涂。
% 写法 \CardIDSample{1/0,2/2,3/2,4/5,5/1,6/2,7/2,8/1,9/5} = 第1列涂 0、第2列涂 2 ……
% 内缩 0.55mm 是为了模拟「学生没涂满」的真实墨迹，别改成满格 —— 满格测不出边界误差。
\def\CardIDSample{}
\def\CardIDSamplePad{0.55}
\def\CardIDTitleY{3.4}      % 标题「学号（9位）」顶
\def\CardIDDotY{6.0}        % 第 0 行涂点顶
\def\CardIDRowH{2.55}       % 涂点行距
\def\CardIDDotH{2.0}        % 涂点高

\newcommand{\gcard@idgrid}{%
	\pgfmathsetmacro{\gcard@idlast}{\CardIDCols-1}%
	% 区宽 = 行标列 + 列数×(格宽+列距) - 末列多的那个列距
	\pgfmathsetmacro{\gcard@idw}{\CardIDLabelW+\CardIDCols*(\CardIDColW+\CardIDColGap)-\CardIDColGap}%
	\pgfmathsetmacro{\CardIDX}{\gcard@headW-\CardIDRightPad-\gcard@idw}%
	\node[anchor=north west, inner sep=0, font=\fontsize{6}{6.6}\selectfont,
		text=djymidnight] at (\CardIDX, -\CardIDTitleY) {学号（9位）};
	\foreach \col in {0,...,\gcard@idlast}{%
		\pgfmathsetmacro{\gcard@idx}{\CardIDX+\CardIDLabelW+\col*(\CardIDColW+\CardIDColGap)}%
		\foreach \row in {0,...,9}{%
			\pgfmathsetmacro{\gcard@idy}{-\CardIDDotY-\row*\CardIDRowH}%
			\draw[djycyan!55, line width=0.4pt, rounded corners=0.4mm]
				(\gcard@idx, \gcard@idy) rectangle ++(\CardIDColW, -\CardIDDotH);
		}%
		% 列位号 1–9（印在末行下方）。9 列横跨 53mm，不加位号学生容易串列
		\node[anchor=north, inner sep=0, font=\fontsize{5}{5.5}\selectfont,
			text=djycyan!80] at
			(\gcard@idx+\CardIDColW/2, -\CardIDDotY-9*\CardIDRowH-\CardIDDotH-0.9)
			{\pgfmathparse{int(\col+1)}\pgfmathresult};
	}%
	\foreach \row in {0,...,9}{%
		\pgfmathsetmacro{\gcard@idy}{-\CardIDDotY-\row*\CardIDRowH-\CardIDDotH/2}%
		\node[anchor=east, inner sep=0, font=\fontsize{6}{6.6}\selectfont,
			text=djymidnight] at (\CardIDX+\CardIDLabelW-0.8, \gcard@idy) {\row};
	}%
	% 样板卡：把 \CardIDSample 里列出的格子涂黑（见文件头注释）
	\ifx\CardIDSample\empty\else
		\foreach \gcard@scc/\gcard@srr in \CardIDSample {%
			\pgfmathsetmacro{\gcard@scx}{\CardIDX+\CardIDLabelW+(\gcard@scc-1)*(\CardIDColW+\CardIDColGap)}%
			\pgfmathsetmacro{\gcard@scy}{-\CardIDDotY-\gcard@srr*\CardIDRowH}%
			\fill[djymidnight]
				(\gcard@scx+\CardIDSamplePad, \gcard@scy-\CardIDSamplePad)
				rectangle ++(\CardIDColW-2*\CardIDSamplePad, -\CardIDDotH+2*\CardIDSamplePad);%
		}%
	\fi
}

% ---------------------------------------------------------------------
% 7. 卡头 / 续页条（tikz 定尺）
% ---------------------------------------------------------------------
\newcommand{\gcard@headcontent}{%
	\gcard@calcwidth
	\gcard@checkid
	\begin{tikzpicture}[x=1mm, y=1mm]
		\draw[djycyan, line width=0.6pt, rounded corners=2pt]
		(0,0) rectangle (\gcard@headW, -\CardHeadHeightMM);
		% 第一行：赛道 · 题型 · 分值 · 时间
		\node[anchor=north west, inner sep=0,
			font=\footnotesize\sffamily\bfseries, text=djycyan]
		at (3.5,-4.4) {\gcard@stage\enspace\gcard@type
			\ifx\gcard@points\empty\else\enspace·\enspace\gcard@points 分\fi
			\ifx\gcard@minutes\empty\else\enspace·\enspace\gcard@minutes 分钟\fi};
		% 第二行：题号
		\node[anchor=north west, inner sep=0, font=\zihao{4}\heiti\bfseries]
		at (3.2,-9.2) {第 \gcard@no 题};
		% 第三行：来源
		\node[anchor=north west, inner sep=0, font=\scriptsize\kaishu, text=djymidnight]
		at (3.5,-17.0) {\gcard@source};
		% 第四行：姓名 / 学号（手写）。首卡右侧是填涂区，学号横线 36mm；
		% 其余卡那块空白腾出来了，把学号横线拉长到 78mm，方便写完整学号
		\ifgcard@showid
			\node[anchor=north west, inner sep=0, font=\small]
			at (3.5,-26.0) {姓名\rule[-1.6mm]{24mm}{0.5pt}\hspace{6mm}学号\rule[-1.6mm]{56mm}{0.5pt}};
		\else
			\node[anchor=north west, inner sep=0, font=\small]
			at (3.5,-26.0) {姓名\rule[-1.6mm]{24mm}{0.5pt}\hspace{6mm}学号\rule[-1.6mm]{78mm}{0.5pt}};
		\fi
		% 学号填涂区（默认只在本份第 1 张卡上印）
		\ifgcard@showid \gcard@idgrid \fi
		% 二维码
		\node[anchor=north east, inner sep=0pt] at (\gcard@headW-3.0, -5.0)
			{\qrcode[height=\CardQRSize]{\gcard@qrtext}};
	\end{tikzpicture}}

\newcommand{\gcard@contheadcontent}{%
	\gcard@calcwidth
	\begin{tikzpicture}[x=1mm, y=1mm]
		\draw[djycyan!55, line width=0.5pt, rounded corners=2pt]
		(0,0) rectangle (\gcard@headW, -\CardContHeadMM);
		\node[anchor=west, inner sep=0, font=\footnotesize\sffamily\bfseries, text=djycyan]
		at (3.5, -\CardContHeadMM/2) {第 \gcard@no 题（续）\enspace·\enspace \gcard@contlabel};
		\node[anchor=east, inner sep=0, font=\scriptsize\kaishu, text=djymidnight]
		at (\gcard@headW-32, -\CardContHeadMM/2) {\gcard@source};
		\node[anchor=north east, inner sep=0pt] at (\gcard@headW-3.0, -3.0)
			{\qrcode[height=\CardQRSize]{\gcard@qrtext}};
	\end{tikzpicture}}

% ---------------------------------------------------------------------
% 7b. 自评条（答区矩形正下方 12mm）
%     四个勾选框，每个配一句直白的原因 —— 学生不用猜「基本会」是什么意思，
%     照着哪条像自己就勾哪条。四档互斥，且与 AI 的错因分组一一对应：
%       顺利完成 ↔ 无错 / 不会计算 ↔ 计算类 / 不会建模 ↔ 建模类 / 没思路 ↔ 概念类
%     它画在答区矩形「之外」：二维码里记的矩形不含它，判分裁块裁不到，
%     自评单独裁一次、单独判，不会干扰 AI 看手写。
% ---------------------------------------------------------------------
\newlength{\CardSelfHeight} \setlength{\CardSelfHeight}{12mm}
\newlength{\CardSelfGap}    \setlength{\CardSelfGap}{5mm}   % 与答题矩形之间的空隙（须 ≥ 裁块外扩 2.5mm + 残差 1mm + 余量）
\newlength{\CardSelfFoot}   \setlength{\CardSelfFoot}{0.5mm} % 条底距版心底（贴底，不再吊在半空）
% 2026-11-16 D30：4.6×2.0 的扁框在实物扫描件上**只剩上下两条细线、像两道横线**，
% 学生认不出是要涂的格子，14 页里有 1 页把勾画到了框右侧的空白处。改成 5mm 见方。
\newlength{\CardSelfBoxW}   \setlength{\CardSelfBoxW}{5.0mm} % 见方 → 一眼看出是「格子」而非下划线
\newlength{\CardSelfBoxH}   \setlength{\CardSelfBoxH}{5.0mm}
\newlength{\CardSelfTextGap}\setlength{\CardSelfTextGap}{2.5mm} % 框右→文字；段内判读窗口靠它躲开印刷字
\def\CardSelfTitle{自评}
\def\CardSelfHint{涂黑一项}
\def\CardSelfOptA{顺利完成}
\def\CardSelfOptB{计算错误}
\def\CardSelfOptC{思路卡壳}
\def\CardSelfOptD{完全没思路}
% 样板卡：1..4 = 涂黑第 n 格，0 = 不涂。内缩 0.9mm 同样是为了模拟手涂不满边。
\def\CardSelfSample{0}
\newcounter{gcard@selfn}

\newcommand{\gcard@selfopt}[2]{% #1 = 方框左边（长度寄存器），#2 = 文案
	% 5mm 见方的空格子，靠左贴齐；学生用涂卡笔/2B 涂满即可。
	% 描边留 0.5pt 浅青：印得出来，又不至于像"已涂"。
	\stepcounter{gcard@selfn}%
	\ifnum\value{gcard@selfn}=\CardSelfSample
		\fill[djymidnight] (#1+0.9mm, \gcard@selfby+0.9mm)
			rectangle ++(\dimexpr\CardSelfBoxW-1.8mm\relax, \dimexpr\CardSelfBoxH-1.8mm\relax);%
	\fi
	\draw[djycyan!55, line width=0.5pt, rounded corners=0.4mm]
		(#1, \gcard@selfby) rectangle ++(\CardSelfBoxW, \CardSelfBoxH);
	% yshift −0.6mm：anchor=west 定的是基线，直接用中线会让文字整体偏高半个字
	\node[anchor=west, inner sep=0, yshift=-0.6mm,
		font=\fontsize{6.5}{7.5}\selectfont, text=djymidnight]
		at (#1+\CardSelfBoxW+\CardSelfTextGap, \gcard@selfmid) {#2};}

\newcommand{\gcard@selfbar}{%
	\setcounter{gcard@selfn}{0}%
	\setlength{\gcard@selfmid}{\CardSelfHeight}\divide\gcard@selfmid by 2
	\setlength{\gcard@selfby}{\dimexpr\CardSelfHeight-\CardSelfBoxH\relax}%
	\divide\gcard@selfby by 2
	% 底条
	\draw[djycyan!55, line width=0.5pt, rounded corners=2pt]
		(0,0) rectangle (\linewidth, \CardSelfHeight);
	% 标题两行：实物反馈「学生不知道要涂」，光印「自评」不够，加一句动作指令
	\node[anchor=west, inner sep=0, font=\fontsize{6.5}{7.5}\selectfont\sffamily\bfseries,
		text=djycyan] at (3.5mm, 7.6mm) {\CardSelfTitle};
	\node[anchor=west, inner sep=0, font=\fontsize{5}{6}\selectfont\sffamily,
		text=djycyan] at (3.5mm, 3.4mm) {\CardSelfHint};
	% 四项等分：从 16mm 起，右留 3mm
	\setlength{\gcard@selfw}{\dimexpr\linewidth-19mm\relax}\divide\gcard@selfw by 4
	\setlength{\gcard@selfx}{16mm}%
	\gcard@selfopt{\gcard@selfx}{\CardSelfOptA}%
	\setlength{\gcard@selfx}{\dimexpr\gcard@selfx+\gcard@selfw\relax}%
	\gcard@selfopt{\gcard@selfx}{\CardSelfOptB}%
	\setlength{\gcard@selfx}{\dimexpr\gcard@selfx+\gcard@selfw\relax}%
	\gcard@selfopt{\gcard@selfx}{\CardSelfOptC}%
	\setlength{\gcard@selfx}{\dimexpr\gcard@selfx+\gcard@selfw\relax}%
	\gcard@selfopt{\gcard@selfx}{\CardSelfOptD}%
}

% ---------------------------------------------------------------------
% 8. 答题区（tikz 定尺，并把本页矩形登记进二维码）
%    \cardanswergrid{高度}{距正文顶的偏移}
% ---------------------------------------------------------------------
\newcommand{\cardanswergrid}[2]{%
	\par
	\setlength{\gcard@ansht}{#1}%
	% 自评条贴版心底放：用当前 \pagetotal 精算可用高度（#2），不靠调用方估算——
	% 估算会在 \vspace 与取整上差 1~2mm，同题两页的自评条就高低不齐了。
	\setlength{\gcard@avail}{\dimexpr\textheight-(#2)\relax}%
	% 空隙（\CardSelfGap）是必须的：判分裁块沿矩形向外留 2.5mm 吸收坐标误差，
	% 而四边残差实测可到 1mm；3mm 时裁块底边正好压在自评条上边框（实测踩到），
	% 故放到 5mm，净余量 2.5mm。
	\ifdim\gcard@ansht>23mm
		\setlength{\gcard@ansht}{\dimexpr\gcard@avail-\CardSelfFoot\relax}%
		\setlength{\gcard@ansansht}{\dimexpr\gcard@ansht-\CardSelfHeight-\CardSelfGap\relax}%
		% 2026-11-16 D35：自评条不再只看答区总高（原门槛 23mm）。
		% 门槛降到 30mm 后会出现 26mm 的窄答区，扣掉 12mm 条 + 5mm 空隙只剩 9mm，
		% 一行都写不满 —— 改成按「扣掉自评条后的净答区」判定，≥3 行才放。
		\ifdim\gcard@ansansht>\CardMinSelfAns
			\setlength{\gcard@seldrop}{\dimexpr\CardSelfHeight+\CardSelfGap\relax}%
			\gdef\gcard@selfflag{1}%
		\else
			\setlength{\gcard@ansht}{\dimexpr\gcard@avail-\CardSafe\relax}%
			\setlength{\gcard@ansansht}{\gcard@ansht}%
			\setlength{\gcard@seldrop}{\z@}%
			\gdef\gcard@selfflag{0}%
		\fi
	\else
		\setlength{\gcard@ansht}{\dimexpr\gcard@ansht-\CardSafe\relax}%
		\ifdim\gcard@ansht<\z@ \setlength{\gcard@ansht}{\z@}\fi
		\setlength{\gcard@ansansht}{\gcard@ansht}%
		\setlength{\gcard@seldrop}{\z@}%
		\gdef\gcard@selfflag{0}%
	\fi
	% 二维码里记的是「答题矩形」，不含自评条 —— 扫描端裁块正好避开它
	\edef\gcard@thisrect{%
		\gcard@mmnum{\gcard@cxmin},%
		\gcard@mmnum{\dimexpr\CardBodyTop+(#2)-\CardMarkOffsetY\relax},%
		\gcard@mmnum{\gcard@cxmax},%
		\gcard@mmnum{\dimexpr\CardBodyTop+(#2)+\gcard@ansansht-\CardMarkOffsetY\relax}}%
	\noindent
	\begin{tikzpicture}[baseline=(current bounding box.south)]
		\useasboundingbox (0,0) rectangle (\linewidth, \gcard@ansht);
		\draw[djycyan!60, line width=0.5pt, rounded corners=2pt]
		(0,\gcard@seldrop) rectangle (\linewidth, \gcard@ansht);
		% 矮答区（净高不足 3 行）按 3 等分拉行距：固定 9mm 会在底部留一条 3mm 的窄缝，
		% 看着像画错。≥3 行时仍是标准 9mm。
		\setlength{\gcard@linegap}{\CardLineStep}%
		\ifdim\dimexpr\gcard@ansht-\gcard@seldrop\relax<27mm
			\setlength{\gcard@linegap}{\dimexpr(\gcard@ansht-\gcard@seldrop)/3\relax}%
		\fi
		\begin{scope}
			\clip (0,\gcard@seldrop) rectangle (\linewidth, \gcard@ansht);
			\draw[djycyan!55, dash pattern=on 2.4pt off 2.4pt, line width=0.4pt,
				xstep=\linewidth, ystep=\gcard@linegap]
			(0,\gcard@seldrop) grid (\linewidth, \gcard@ansht);
		\end{scope}
		\ifdim\gcard@seldrop>\z@ \gcard@selfbar \fi
	\end{tikzpicture}%
	\par}

\newcommand{\cardanswerpage}{%
	\newpage
	\gdef\gcard@pagekind{A}%
	\gdef\gcard@contlabel{答题区}%
	\setlength{\gcard@ansht}{\textheight}%
	\cardanswergrid{\gcard@ansht}{\z@}}

% ---------------------------------------------------------------------
% 9. 题面 + 自动答区
%    题面先装 vbox 量真实高度（放得下就直接 \unvbox 用这次排版，
%    放不下才丢弃盒子改走流式重排，跨页时每页自动带续页条）。
% ---------------------------------------------------------------------
\gdef\gcard@modename{next}
\newcount\gcard@bodypages
\newcount\gcard@anspages
\newcount\gcard@pgstart
\newbox\gcard@bodybox

\newcommand{\gcard@report}[5]{%
	\typeout{CARD id=\gcard@id\ no=\gcard@no\ mode=#3 pages=#4}%
	\typeout{CARDNUM body=#1\space ans=#2\space rest=#5\space bp=\the\gcard@bodypages\space ap=\the\gcard@anspages}}

% 把 prob 计数器钉到本卡题号（no=3 → 下一次 \refstepcounter 得 3）
% 量高与正式排版各调一次：两次都会各自自增一次，必须各自归零
\newcommand{\gcard@pinprob}{%
	\ifx\gcard@no\empty\else
		\setcounter{prob}{\gcard@no}\addtocounter{prob}{-1}%
	\fi}

% 量高
\newcommand{\gcard@measure}[1]{%
	\gcard@pinprob
	\setbox\gcard@bodybox\vbox{%
		\hsize=\linewidth \columnwidth=\linewidth \linewidth=\linewidth
		#1}%
	\setlength{\gcard@bodyht}{\dimexpr\ht\gcard@bodybox+\dp\gcard@bodybox\relax}}

% 落到页面上：放得下就 unvbox（不重排），放不下就流式重排
% 结果写进 \gcard@bodypages / \gcard@restspace（末页剩余高度）
\newcommand{\gcard@typeset}[1]{%
	\gcard@pinprob
	\ifdim\gcard@bodyht>\textheight
		\setbox\gcard@bodybox=\box\voidb@x
		#1\par
		\gcard@bodypages=\value{page}%
		\advance\gcard@bodypages by -\gcard@pgstart
		\advance\gcard@bodypages by \@ne
		\setlength{\gcard@restspace}{\dimexpr\textheight-\pagetotal\relax}%
		\ifdim\gcard@restspace<\z@ \setlength{\gcard@restspace}{\z@}\fi
	\else
		\unvbox\gcard@bodybox
		\par
		\gcard@bodypages=\@ne
		\setlength{\gcard@restspace}{\dimexpr\textheight-\gcard@bodyht\relax}%
	\fi}

% 追加整页答区
\newcommand{\gcard@emitanswers}{%
	\gcard@pgstart=\gcard@anspages
	\loop
		\ifnum\gcard@pgstart>\z@
			\cardanswerpage
			\advance\gcard@pgstart by -\@ne
	\repeat}

% 本文件第几张卡（决定填涂区印不印）。
% ⚠ 本类**只支持一卡一 tex**：页眉是 \fancyhead，在 shipout 时才展开 \gcard@no /
% \gcard@id / \gcard@pagekind，并用「page=1」区分卡头与续页条。把多道题塞进同一个
% tex，第 2 张起会全部印成续页条 + 上一张的题号（实测「第 3 题（续）· 答题区」下面
% 排着第 2 题的正文）。出卡器对每题单独生成一个 .tex，正是为此。
\newcommand{\gcard@newcard}{%
	\advance\gcard@cardidx by \@ne}%

% \CardQuestion{题面}
%   半页规则：末页剩余 ≥ 半页 → 不加整页；< 半页 → 加 1 整页
%   同页答区：剩余 ≥ CardMinAnswer 才画（不足就纯留白，不画碎片框）
\newcommand{\CardQuestion}[1]{%
	\gdef\gcard@pagekind{Q}%
	\gdef\gcard@thisrect{-}%
	\gdef\gcard@selfflag{0}%
	% 本文件第几张卡（决定填涂区印不印）
	\gcard@newcard
	\gcard@pgstart=\value{page}%
	\gcard@measure{#1}%
	\gcard@typeset{#1}%
	% 需要追加的整页数
	\gcard@anspages=\z@
	\ifdim\gcard@restspace<\CardHalfPage \gcard@anspages=\@ne \fi
	% 兜底：剩余连同页答区的门槛都不到时，同页不画，必须补一整页，
	% 否则这张卡只有题面、没有任何书写空间（--min-answer 大于半页时会踩到）
	\ifdim\gcard@restspace<\CardMinAnswer
		\ifnum\gcard@anspages=\z@ \gcard@anspages=\@ne \fi
	\fi
	\ifnum\CardAnswerPages>\z@ \gcard@anspages=\CardAnswerPages \fi
	% 同页答区
	\ifdim\gcard@restspace>\CardMinAnswer
		\vspace{\CardGap}%
		\setlength{\gcard@ansht}{\dimexpr\gcard@restspace-\CardGap\relax}%
		\cardanswergrid{\gcard@ansht}{\pagetotal}%
	\else
		\setlength{\gcard@ansht}{\z@}%
	\fi
	% 判定标签：题面本身跨页**优先**。原先 multipage 只在「没画同页答区」分支里判，
	% 于是「跨页 + 末页剩得多」被误标成 same（报告里 same 却 2 页，自相矛盾）。
	\ifnum\gcard@bodypages>\@ne
		\gdef\gcard@modename{multipage}%
	\else
		\ifdim\gcard@restspace>\CardMinAnswer
			\ifnum\gcard@anspages>\z@ \gdef\gcard@modename{split}%
			\else \gdef\gcard@modename{same}\fi
		\else
			\gdef\gcard@modename{next}%
		\fi
	\fi
	\setlength{\gcard@sideans}{\gcard@ansansht}%   % 报告口径用**净高**（可写面积），不含自评条与空隙
	\gcard@emitanswers
	\gcard@report{\the\gcard@bodyht}{\the\gcard@sideans}{\gcard@modename}%
		{\the\value{page}}{\the\gcard@restspace}%
}

% \CardQuestionNL{题面}  —— 无论题面长短，强制另外一整页答区（不画同页答区）
\newcommand{\CardQuestionNL}[1]{%
	\gdef\gcard@pagekind{Q}%
	\gdef\gcard@thisrect{-}%
	\gdef\gcard@selfflag{0}%
	% 本文件第几张卡（决定填涂区印不印）
	\gcard@newcard
	\gcard@pgstart=\value{page}%
	\gcard@measure{#1}%
	\gcard@typeset{#1}%
	\setlength{\gcard@ansht}{\z@}%
	\setlength{\gcard@sideans}{\z@}%
	\gcard@anspages=\@ne
	\ifnum\CardAnswerPages>\z@ \gcard@anspages=\CardAnswerPages \fi
	\gcard@emitanswers
	\gcard@report{\the\gcard@bodyht}{\the\gcard@ansht}{forced}{\the\value{page}}{\the\gcard@restspace}%
}

% \CardQuestionOnly{题面}  —— 只排题面，不排答题区（答案版 / 讲评版）
\newcommand{\CardQuestionOnly}[1]{%
	\gdef\gcard@pagekind{Q}%
	\gdef\gcard@thisrect{-}%
	\gdef\gcard@selfflag{0}%
	% 本文件第几张卡（决定填涂区印不印）
	\gcard@newcard
	\gcard@pgstart=\value{page}%
	\gcard@measure{#1}%
	\gcard@typeset{#1}%
	\gcard@anspages=\z@
	\gcard@report{\the\gcard@bodyht}{\z@}{answeronly}{\the\value{page}}{\the\gcard@restspace}%
}

\makeatother
\endinput
