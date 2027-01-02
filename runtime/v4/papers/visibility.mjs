/**
 * 我的试卷（M4）：学生可见性判定、列表/摘要、卷树过滤、按卷答案上下文。
 * 可见性唯一规则：
 *   paper 节点 && publish.status==='published' &&
 *   ( audience==='my_students' → student.teacherId 存在 && publish.publishedBy===student.teacherId && 该老师 active
 *   | audience==='student_ids' → publish.studentIds 含 student.id )
 * 学生响应过滤（GET /physics-bank-v2/papers）也在这里：只保留可见已发布卷 + 祖先文件夹；
 * 去掉 publish 字段（含 studentIds 等他人信息）、file、sourceGroups；stats 重算。
 */
import fs from 'node:fs';
import path from 'node:path';

import { resolveAnswerVisible } from '../authz/projection.mjs';
import { TEACHERS_GROUP_ID } from './space.mjs';

function safeParseStore(raw) {
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.paperTree && Array.isArray(parsed.paperTree.nodes)) return parsed;
    } catch { /* ignore */ }
    return null;
}

export function createPapersAccess({ dataRoot, log = () => {} }) {
    const file = path.join(dataRoot, '工具箱', '试卷', 'papers.json');

    /** 读节点表（读不到/损坏都按空卷树处理，只读场景不抛错）。 */
    function readNodes() {
        try {
            if (!fs.existsSync(file)) return [];
            const parsed = safeParseStore(fs.readFileSync(file, 'utf8'));
            return parsed ? parsed.paperTree.nodes : [];
        } catch (error) {
            log(`[v4-papers] 读取 papers.json 失败：${String(error?.message ?? error)}`);
            return [];
        }
    }

    function teacherOfStudent(student, accounts) {
        try { return accounts.teacherOf(student); } catch { return null; }
    }

    function visible(node, student, teacher) {
        if (!node || node.type !== 'paper' || !student) return false;
        const publish = node.publish;
        if (!publish || publish.status !== 'published') return false;
        if (publish.audience === 'my_students') {
            return Boolean(student.teacherId)
                && publish.publishedBy === student.teacherId
                && Boolean(teacher) && teacher.role === 'teacher' && teacher.status === 'active';
        }
        if (publish.audience === 'student_ids') {
            return Array.isArray(publish.studentIds) && publish.studentIds.includes(student.id);
        }
        return false;
    }

    /**
     * 文件夹路径（不含自身名）。M10（D4/D6）：系统组（教师试卷）永不出现在路径里；
     * 学生视图下空间根（我的试卷）也不出现（与卷树剔除空间根后的层级一致）。
     */
    function folderPathOf(nodes, node, { skipSpaceRoots = false } = {}) {
        const byId = new Map(nodes.map((entry) => [entry.id, entry]));
        const parts = [];
        let cur = node?.parent ?? null;
        let guard = 0;
        while (cur && guard < 32) {
            const folder = byId.get(cur);
            if (!folder) break;
            const hidden = folder.system === true || folder.id === TEACHERS_GROUP_ID || (skipSpaceRoots && folder.space === true);
            if (!hidden && folder.name) parts.unshift(String(folder.name));
            cur = folder.parent ?? null;
            guard += 1;
        }
        return parts.filter((part) => part !== '').join(' / ');
    }

    /** 学生的「我的试卷」列表（按发布时间倒序）。 */
    function listMyPapers(student, accounts) {
        const nodes = readNodes();
        const teacher = teacherOfStudent(student, accounts);
        const items = [];
        for (const node of nodes) {
            if (!visible(node, student, teacher)) continue;
            const publish = node.publish;
            const count = Array.isArray(publish.snapshot?.qids) ? publish.snapshot.qids.length : (Array.isArray(node.ids) ? node.ids.length : 0);
            items.push({
                paperId: node.id,
                name: String(node.name ?? ''),
                folderPath: folderPathOf(nodes, node, { skipSpaceRoots: true }),
                publisherName: String(publish.publishedByName ?? ''),
                publishedAt: String(publish.publishedAt ?? ''),
                questionCount: count,
                _sort: String(publish.publishedAt ?? '')
            });
        }
        items.sort((a, b) => b._sort.localeCompare(a._sort));
        return items.map(({ _sort, ...rest }) => rest);
    }

    /** 学生可见的单个试卷摘要（含答案生效值）；不可见/不存在返回 null。 */
    function getMyPaper(student, accounts, paperId) {
        const nodes = readNodes();
        const node = nodes.find((entry) => entry && entry.id === paperId);
        const teacher = teacherOfStudent(student, accounts);
        if (!node || !visible(node, student, teacher)) return null;
        const publish = node.publish;
        const answerVisible = resolveAnswerVisible({ user: student, teacher }, { publish });
        return {
            paper: {
                paperId: node.id,
                name: String(node.name ?? ''),
                folderPath: folderPathOf(nodes, node, { skipSpaceRoots: true }),
                publisherName: String(publish.publishedByName ?? ''),
                publishedAt: String(publish.publishedAt ?? ''),
                questionCount: Array.isArray(publish.snapshot?.qids) ? publish.snapshot.qids.length : (Array.isArray(node.ids) ? node.ids.length : 0)
            },
            answerVisible,
            answerSource: publish.answerOverride === 'inherit' ? 'teacher_default' : 'paper_override'
        };
    }

    /** 学生可见的试卷节点（含 publish.snapshot）；供导出取快照用。 */
    function getVisibleNode(student, accounts, paperId) {
        const nodes = readNodes();
        const node = nodes.find((entry) => entry && entry.id === paperId);
        const teacher = teacherOfStudent(student, accounts);
        if (!node || !visible(node, student, teacher)) return null;
        return node;
    }

    /** 按卷的发布上下文（供 X-PB4-Paper 校验）：不可见则返回 null。 */
    function answerContextForPaper(student, teacher, paperId) {
        const nodes = readNodes();
        const node = nodes.find((entry) => entry && entry.id === paperId);
        if (!node || !visible(node, student, teacher)) return null;
        return { publish: node.publish };
    }

    /**
     * 去掉学生不该看到的节点字段（publish 含 studentIds/publishedBy 等）。
     * M10（D6）：keptFolderIds 为本次过滤保留的文件夹集合；父节点不在其中（系统组/空间根被剔除）→ parent 置 null 提到顶层。
     */
    function stripNodeForStudent(node, keptFolderIds = null) {
        const copy = { ...node };
        delete copy.publish;
        delete copy.exportDir;
        if (copy.parent === TEACHERS_GROUP_ID) copy.parent = null;
        if (keptFolderIds && copy.parent && !keptFolderIds.has(copy.parent)) copy.parent = null;
        delete copy.ownerId;
        delete copy.space;
        delete copy.locked;
        delete copy.system;
        delete copy._pb4Writable;
        delete copy._pb4Target;
        delete copy._pb4OwnerName;
        return copy;
    }

    /**
     * 过滤学生 GET /physics-bank-v2/papers 的 JSON 响应文本（guard 钩子）。
     * 只保留：可见已发布卷 + 其祖先文件夹；重算 stats；删 file / sourceGroups。
     */
    function filterPapersText(text, student, accounts) {
        let parsed;
        try { parsed = JSON.parse(text); } catch { return text; }
        if (!parsed || typeof parsed !== 'object' || !parsed.paperTree || !Array.isArray(parsed.paperTree.nodes)) return text;
        const nodes = parsed.paperTree.nodes;
        const teacher = teacherOfStudent(student, accounts);
        const visiblePapers = nodes.filter((node) => visible(node, student, teacher));
        const visibleIds = new Set(visiblePapers.map((node) => node.id));
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const keepFolders = new Set();
        for (const paper of visiblePapers) {
            let cur = paper.parent ?? null;
            let guard = 0;
            while (cur && guard < 32) {
                const folder = byId.get(cur);
                if (!folder) break;
                // M10（D6）：系统组与教师空间根不下发给学生，也不作为祖先文件夹保留
                const hidden = folder.system === true || folder.space === true || folder.id === TEACHERS_GROUP_ID;
                if (!hidden) keepFolders.add(folder.id);
                cur = folder.parent ?? null;
                guard += 1;
            }
        }
        const kept = [];
        const uniqueQids = new Set();
        for (const node of nodes) {
            if (node.type === 'paper' && visibleIds.has(node.id)) {
                kept.push(stripNodeForStudent(node, keepFolders));
                for (const qid of (Array.isArray(node.publish?.snapshot?.qids) ? node.publish.snapshot.qids : (node.ids ?? []))) uniqueQids.add(String(qid));
            } else if (node.type === 'folder' && keepFolders.has(node.id) && node.id !== TEACHERS_GROUP_ID) {
                kept.push(stripNodeForStudent(node, keepFolders));
            }
        }
        parsed.paperTree = { ...parsed.paperTree, nodes: kept };
        parsed.stats = {
            papers: kept.filter((node) => node.type === 'paper').length,
            folders: kept.filter((node) => node.type === 'folder').length,
            questions: uniqueQids.size
        };
        if ('sourceGroups' in parsed) parsed.sourceGroups = {};
        delete parsed.file;
        return JSON.stringify(parsed);
    }

    return { readNodes, visible, listMyPapers, getMyPaper, getVisibleNode, answerContextForPaper, filterPapersText, folderPathOf };
}
