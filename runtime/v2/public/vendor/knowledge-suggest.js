/**
 * 知识点**关键词建议**（无模型时的兜底；语义标注更准，见 tools/knowledge-digest/merge）。
 *
 * 规则：① 正文关键词 → 知识点名字片段（下面的 TABLE）；② 来源主题（`05周 曲线运动1` → `曲线运动`）；
 * ③ 还空着时用"正文里出现的知识点名字"（只挑长的，避免泛词）。
 * 结果**只从库里的点里选**，所以一定可索引。
 */
const TABLE = [
  [/传送带/, '传送带模型'], [/板块|滑板|长木板/, '板块模型'], [/平抛|斜抛|抛体/, '抛体运动'],
  [/圆周运动|向心力|向心加速度/, '圆周运动'], [/小船过河|合运动|分运动/, '运动的合成分解'],
  [/匀变速|加速度/, '匀变速直线运动'], [/追及|相遇/, '追及'], [/自由落体/, '自由落体'],
  [/弹簧|劲度系数|胡克/, '胡克定律'], [/摩擦力|最大静摩擦|滑动摩擦/, '摩擦力'],
  [/受力分析|整体法|隔离法/, '受力分析'], [/牛顿第二定律|牛顿运动定律/, '牛顿第二定律'],
  [/超重|失重/, '超重'], [/共点力|平衡/, '共点力平衡'], [/临界|极值/, '临界极值'],
  [/动能定理/, '动能定理'], [/机械能守恒/, '机械能守恒'], [/功能关系|摩擦生热/, '功能关系'],
  [/动量守恒/, '动量守恒'], [/碰撞|弹性碰撞/, '碰撞'], [/冲量|动量定理/, '动量定理'],
  [/万有引力|引力常量/, '万有引力定律'], [/开普勒/, '开普勒'], [/卫星|同步卫星|变轨/, '人造天体'],
  [/双星|多星/, '双星'], [/库仑/, '库仑定律'], [/电场强度|场强|电场线/, '电场强度'],
  [/电势|等势面|电势差/, '电势'], [/电容器|电容/, '电容器'], [/带电粒子.*偏转|类平抛/, '带电粒子'],
  [/欧姆定律|电阻定律/, '欧姆定律'], [/电功率|焦耳定律/, '电功率'], [/电动势|内阻|闭合电路/, '闭合电路的欧姆定律'],
  [/电流表|电压表|改装/, '多用电表'], [/滑动变阻器|分压|限流/, '分压'], [/多用电表|欧姆表/, '多用电表'],
  [/传感器|热敏|光敏/, '传感器'], [/变压器|原线圈|副线圈/, '变压器'], [/远距离输电|输电线/, '远距离输电'],
  [/安培力/, '安培力'], [/洛伦兹力/, '洛伦兹力'], [/回旋加速器|质谱/, '带电粒子在有界磁场'],
  [/磁通量|法拉第|电磁感应/, '电磁感应'], [/楞次定律|右手定则|左手定则/, '楞次定律'], [/自感|涡流/, '自感'],
  [/分子|布朗运动|阿伏伽德罗/, '分子动理论'], [/气体|理想气体/, '理想气体状态方程'], [/内能|热力学/, '热力学定律'],
  [/折射|全反射|干涉|衍射|偏振/, '光的'], [/光电效应|光子|康普顿/, '光电效应'],
  [/比结合能|核反应|衰变|半衰期/, '原子核'], [/能级|氢原子|玻尔/, '氢原子'],
  [/游标卡尺/, '游标卡尺'], [/螺旋测微器|千分尺/, '螺旋测微器'], [/测定.*电阻率/, '电阻率'],
  [/描绘.*伏安特性/, '伏安特性'], [/误差|有效数字/, '有效数字']
];

/** 来源主题词（去掉周数/套话）。 */
function topicsOf(source) {
    const raw = String(source ?? '').replace(/^\s*\d+\s*周\s*/, '');
    const cleaned = raw
        .replace(/[（(].*?[）)]/g, '')
        .replace(/滚动测试|学生定稿|学生版定稿|训练|专题|综合|基础|检测|练习|\d+/g, '')
        .trim();
    return cleaned.split(/[、，,\s]+/).map((topic) => topic.trim()).filter((topic) => topic.length >= 2);
}

/** 去括号说明。 */
function bareName(name) {
    return String(name ?? '').replace(/[（(].*?[）)]/g, '').trim();
}

/**
 * 给一条题目建议知识点。
 * @param tex 片段正文。
 * @param source 来源标题。
 * @param points 知识点库（`[{ library, id, name, path }]`）。
 * @param limit 最多几个（默认 3）。
 * @returns {Array<{library, id, name, path}>}
 */
function suggestKnowledge(tex, source, points, limit = 3) {
    const list = Array.isArray(points) ? points : [];
    const text = String(tex ?? '');
    const chosen = [];
    const seen = new Set();
    const push = (point) => {
        if (point === undefined || point === null) return;
        const key = `${point.library}:${point.id}`;
        if (seen.has(key) || chosen.length >= limit) return;
        seen.add(key);
        chosen.push({ library: point.library, id: point.id, name: point.name, path: point.path ?? [] });
    };

    // ① 正文关键词
    for (const [pattern, fragment] of TABLE) {
        if (!pattern.test(text)) continue;
        push(list.find((point) => String(point.name).includes(fragment)));
    }
    // ② 来源主题
    for (const topic of topicsOf(source)) {
        push(list.find((point) => [point.root, point.board, ...(point.path ?? [])].filter(Boolean).join('/').includes(topic)
            || String(point.name).includes(topic)));
    }
    // ③ 兜底：正文里出现的长名字
    if (chosen.length === 0) {
        const byBare = new Map(list.map((point) => [bareName(point.name), point]));
        const names = [...byBare.keys()].filter((name) => name.length >= 4).sort((a, b) => b.length - a.length).slice(0, 400);
        for (const name of names) {
            if (!text.includes(name)) continue;
            push(byBare.get(name));
            break;
        }
    }
    return chosen;
}

window.PhysicsKnowledgeSuggest = { TABLE, topicsOf, suggestKnowledge };
