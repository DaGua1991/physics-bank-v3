/**
 * 精品卷发布存储（M4）：读写 <DataRoot>/工具箱/试卷/papers.json 的节点 `publish` 字段。
 * 原则：
 *   - 不新建库、不搬文件；v3 的节点字段原样保留，只加 `publish`（v3 写回时未知键保留，互不破坏）。
 *   - 写前 .bak、原子写（tmp→rename）、写后 JSON 复验；失败从 .bak 还原。
 *   - 进程内互斥串行（与 v3 papers.mjs 的写窗口尽量错开；极端竞态在方案 R1 已记录）。
 */
import fs from 'node:fs';
import path from 'node:path';

import { createMutex } from '../http/mutex.mjs';
import { writeAtomicJson } from '../util/atomic.mjs';
import { resolveAnswerVisible } from '../authz/projection.mjs';

const OVERRIDES = new Set(['inherit', 'allow', 'deny']);
const AUDIENCES = new Set(['my_students', 'student_ids']);
const MAX_STUDENTS = 500;

export class PublishError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function createPublishStore({ dataRoot, accounts, audit = null, log = () => {}, now = () => new Date() }) {
    const file = path.join(dataRoot, '工具箱', '试卷', 'papers.json');
    const mutex = createMutex();

    function emptyStore() {
        return { version: 1, paperTree: { nodes: [] }, sourceGroups: {} };
    }

    /** 读 papers.json：文件不存在 → 空库；损坏 → 抛错（写操作绝不覆盖坏文件）。 */
    function readStoreStrict() {
        if (!fs.existsSync(file)) return emptyStore();
        let parsed;
        try {
            parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (error) {
            throw new PublishError(500, 'PUBLISH_STORE_BROKEN', `papers.json 解析失败，已停止写入：${String(error?.message ?? error)}`);
        }
        if (!isPlainObject(parsed) || !isPlainObject(parsed.paperTree) || !Array.isArray(parsed.paperTree.nodes)) {
            throw new PublishError(500, 'PUBLISH_STORE_BROKEN', 'papers.json 结构异常（缺少 paperTree.nodes），已停止写入');
        }
        return parsed;
    }

    /** 原子写 + 写前 .bak（writeAtomicJson 的 backup）+ 写后复验；复验失败从 .bak 还原。 */
    function writeStoreChecked(next) {
        const nodeCount = next.paperTree.nodes.length;
        try {
            writeAtomicJson(file, next, { mode: 0o644, backup: true });
            const check = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (!isPlainObject(check) || !isPlainObject(check.paperTree) || !Array.isArray(check.paperTree.nodes)) {
                throw new Error('复验失败：结构异常');
            }
            if (check.paperTree.nodes.length !== nodeCount) throw new Error('复验失败：节点数与写入不一致');
        } catch (error) {
            try {
                if (fs.existsSync(`${file}.bak`)) fs.copyFileSync(`${file}.bak`, file);
            } catch { /* 还原失败也只记录 */ }
            log(`[v4-publish] 写回失败：${String(error?.message ?? error)}`);
            throw new PublishError(500, 'PUBLISH_WRITE_FAILED', `写回 papers.json 失败，已尝试从 .bak 还原：${String(error?.message ?? error)}`);
        }
    }

    function findPaper(store, paperId) {
        const node = store.paperTree.nodes.find((entry) => entry && entry.id === paperId);
        if (!node) throw new PublishError(404, 'PAPER_NOT_FOUND', '试卷不存在');
        if (node.type !== 'paper') throw new PublishError(404, 'PAPER_NOT_FOUND', '目标不是试卷');
        return node;
    }

    function isPublished(node) {
        return Boolean(node.publish && node.publish.status === 'published' && node.publish.publishedBy);
    }

    function ensurePublisher(actor, node) {
        if (!isPublished(node)) return;
        if (actor.role === 'admin') return;
        if (node.publish.publishedBy !== actor.id) {
            throw new PublishError(403, 'NOT_PUBLISHER', '只有发布人或管理员可以修改/撤回该发布');
        }
    }

    /** owner = 发布人身份 {id, role}（admin 代管更新时仍是原发布人，不是当前操作者）。 */
    function normalizeAudience(owner, body, fallbackStudentIds) {
        const audience = body?.audience;
        if (!AUDIENCES.has(audience)) {
            throw new PublishError(400, 'VALIDATION_FAILED', 'audience 必须是 my_students 或 student_ids', { field: 'audience' });
        }
        if (audience === 'my_students') {
            if (owner.role !== 'teacher') {
                throw new PublishError(400, 'AUDIENCE_REQUIRES_TEACHER', '“全部我的学生”仅教师可用；管理员请用“指定学生”');
            }
            return { audience, studentIds: [] };
        }
        const raw = body?.studentIds !== undefined ? body.studentIds : fallbackStudentIds;
        const list = Array.isArray(raw) ? raw : [];
        const ids = [...new Set(list.map((value) => String(value ?? '').trim()).filter(Boolean))];
        if (ids.length === 0) {
            throw new PublishError(400, 'VALIDATION_FAILED', '指定学生时 studentIds 至少要有一个学生', { field: 'studentIds' });
        }
        if (ids.length > MAX_STUDENTS) {
            throw new PublishError(400, 'VALIDATION_FAILED', `studentIds 最多 ${MAX_STUDENTS} 个`, { field: 'studentIds' });
        }
        for (const id of ids) {
            const target = accounts.getById(id);
            if (!target || target.role !== 'student') {
                throw new PublishError(400, 'STUDENT_NOT_FOUND', `学生不存在：${id}`, { studentId: id });
            }
            if (owner.role === 'teacher' && target.teacherId !== owner.id) {
                throw new PublishError(400, 'STUDENT_NOT_YOURS', `只能指定自己名下的学生：${target.displayName || target.username || id}`, { studentId: id });
            }
        }
        return { audience, studentIds: ids };
    }

    function normalizeOverride(value) {
        if (value === undefined) return undefined;
        if (!OVERRIDES.has(value)) {
            throw new PublishError(400, 'VALIDATION_FAILED', 'answerOverride 只能是 inherit / allow / deny', { field: 'answerOverride' });
        }
        return value;
    }

    function snapshotOf(node) {
        const qids = [...new Set((Array.isArray(node.ids) ? node.ids : []).map((id) => String(id)).filter(Boolean))];
        if (qids.length === 0) throw new PublishError(400, 'EMPTY_PAPER', '试卷里还没有题目，不能发布');
        const exportConfig = isPlainObject(node.exportConfig) ? JSON.parse(JSON.stringify(node.exportConfig)) : null;
        return { qids, count: qids.length, exportConfig, takenAt: now().toISOString() };
    }

    function publicPublish(publish) {
        if (!publish) return null;
        const copy = JSON.parse(JSON.stringify(publish));
        return copy;
    }

    function auditWrite(actor, ip, action, paperId, summary) {
        if (!audit || typeof audit.write !== 'function') return;
        audit.write({
            actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action,
            targetType: 'paper', targetId: paperId, summary, result: 'ok', ip: ip ?? undefined
        });
    }

    /** POST /papers/{id}/publish：首次发布 / 已发布时更新发布（刷新快照）。 */
    async function publish(actor, ip, paperId, body = {}) {
        return mutex.run(() => {
            const store = readStoreStrict();
            const node = findPaper(store, paperId);
            const existing = isPlainObject(node.publish) ? node.publish : null;
            const already = isPublished(node);
            if (already) ensurePublisher(actor, node);
            // 发布身份：首次发布 = 当前操作者；更新发布 = 原发布人（admin 代管不改归属，校验仍按原发布人）
            const ownerUser = already ? accounts.getById(existing.publishedBy) : actor;
            const owner = { id: already ? existing.publishedBy : actor.id, role: ownerUser && ownerUser.role === 'teacher' ? 'teacher' : 'admin' };
            const audience = normalizeAudience(owner, body);
            const override = normalizeOverride(body.answerOverride);
            const snapshot = snapshotOf(node);
            const stamp = now().toISOString();
            const publisher = already
                ? { id: existing.publishedBy, name: existing.publishedByName ?? '' }
                : { id: actor.id, name: actor.displayName || actor.username || actor.id };
            const next = {
                status: 'published',
                audience: audience.audience,
                ...(audience.audience === 'student_ids' ? { studentIds: audience.studentIds } : {}),
                answerOverride: override !== undefined ? override : (existing?.answerOverride ?? 'inherit'),
                publishedBy: publisher.id,
                publishedByName: publisher.name,
                publishedAt: already ? (existing.publishedAt ?? stamp) : stamp,
                updatedAt: stamp,
                version: (Number(existing?.version) || 0) + 1,
                snapshot
            };
            node.publish = next;
            writeStoreChecked(store);
            auditWrite(actor, ip, already ? 'paper.publish.update' : 'paper.publish', paperId,
                `${already ? '更新发布' : '发布'}「${String(node.name ?? '').slice(0, 40)}」→ ${next.audience === 'my_students' ? '全部我的学生' : `${next.studentIds.length} 名指定学生`}，答案=${next.answerOverride}`);
            return { paperId, publish: publicPublish(next) };
        });
    }

    /** POST /papers/{id}/unpublish：published → draft（保留快照与发布人）。 */
    async function unpublish(actor, ip, paperId) {
        return mutex.run(() => {
            const store = readStoreStrict();
            const node = findPaper(store, paperId);
            if (!isPublished(node)) throw new PublishError(409, 'NOT_PUBLISHED', '该试卷当前未发布');
            ensurePublisher(actor, node);
            const stamp = now().toISOString();
            node.publish = {
                ...node.publish,
                status: 'draft',
                updatedAt: stamp,
                version: (Number(node.publish.version) || 0) + 1
            };
            writeStoreChecked(store);
            auditWrite(actor, ip, 'paper.unpublish', paperId, `撤回「${String(node.name ?? '').slice(0, 40)}」`);
            return { paperId, publish: publicPublish(node.publish) };
        });
    }

    /** PATCH /papers/{id}/publish：只改范围/答案覆盖，不改快照。 */
    async function patch(actor, ip, paperId, body = {}) {
        return mutex.run(() => {
            const store = readStoreStrict();
            const node = findPaper(store, paperId);
            if (!isPublished(node)) throw new PublishError(409, 'NOT_PUBLISHED', '该试卷当前未发布，不能修改发布设置');
            ensurePublisher(actor, node);
            const cur = node.publish;
            const hasAudience = body.audience !== undefined;
            const hasStudentIds = body.studentIds !== undefined;
            const hasOverride = body.answerOverride !== undefined;
            if (!hasAudience && !hasStudentIds && !hasOverride) {
                throw new PublishError(400, 'VALIDATION_FAILED', '至少要修改 audience / studentIds / answerOverride 之一');
            }
            const ownerUser = accounts.getById(cur.publishedBy);
            const owner = { id: cur.publishedBy, role: ownerUser && ownerUser.role === 'teacher' ? 'teacher' : 'admin' };
            let audience = cur.audience;
            let studentIds = Array.isArray(cur.studentIds) ? cur.studentIds : [];
            if (hasAudience || hasStudentIds) {
                const normalized = normalizeAudience(owner, {
                    audience: hasAudience ? body.audience : cur.audience,
                    studentIds: hasStudentIds ? body.studentIds : studentIds
                });
                audience = normalized.audience;
                studentIds = normalized.studentIds;
            }
            const override = hasOverride ? normalizeOverride(body.answerOverride) : cur.answerOverride;
            const stamp = now().toISOString();
            const next = {
                ...cur,
                audience,
                ...(audience === 'student_ids' ? { studentIds } : {}),
                answerOverride: override ?? cur.answerOverride,
                updatedAt: stamp,
                version: (Number(cur.version) || 0) + 1
            };
            if (audience === 'my_students') delete next.studentIds;
            node.publish = next;
            writeStoreChecked(store);
            auditWrite(actor, ip, 'paper.publish.update', paperId,
                `调整发布「${String(node.name ?? '').slice(0, 40)}」范围=${next.audience === 'my_students' ? '全部我的学生' : `${studentIds.length} 名指定学生`}，答案=${next.answerOverride}`);
            return { paperId, publish: publicPublish(next) };
        });
    }

    /** GET /papers/{id}/publish：发布信息 + 每个接收学生的答案生效值预览。 */
    function summary(actor, paperId) {
        const store = readStoreStrict();
        const node = findPaper(store, paperId);
        if (isPublished(node)) ensurePublisher(actor, node);
        const publish = isPublished(node) ? node.publish : null;
        let publisherStudentAnswerAccess = null;
        const receivers = [];
        if (publish) {
            const publisherIsTeacher = publish.publishedBy;
            const publisher = accounts.getById(publisherIsTeacher);
            if (publisher && publisher.role === 'teacher') publisherStudentAnswerAccess = Boolean(publisher.studentAnswerAccess);
            const targets = publish.audience === 'my_students'
                ? accounts.studentsOf(publish.publishedBy).filter((student) => student.status === 'active')
                : (Array.isArray(publish.studentIds) ? publish.studentIds : [])
                    .map((id) => accounts.getById(id))
                    .filter((student) => student && student.role === 'student' && student.status === 'active');
            for (const student of targets) {
                const teacher = accounts.teacherOf(student);
                const effectiveAnswerVisible = resolveAnswerVisible({ user: student, teacher }, { publish });
                receivers.push({
                    id: student.id,
                    displayName: student.displayName || student.username || student.id,
                    effectiveAnswerVisible,
                    answerSource: publish.answerOverride === 'inherit' ? 'teacher_default' : 'paper_override'
                });
            }
        }
        return {
            paperId,
            name: node.name ?? '',
            publish: publicPublish(publish),
            publisherStudentAnswerAccess,
            receivers
        };
    }

    return { file, publish, unpublish, patch, summary, readStoreStrict };
}
