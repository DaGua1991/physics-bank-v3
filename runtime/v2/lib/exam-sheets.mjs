/**
 * 考试阅卷 · 成绩表导出构建器（G1）：CSV（BOM + CRLF + RFC4180）与最小 OOXML XLSX。
 *
 * 纯数据 → 文本/字节，不读写状态；XLSX 用 zip-lite.mjs 在考试 exports 下临时目录打包后读回并清理。
 * 三种 layout：score（学生成绩表）/ question（题目分析）/ raw（原始明细）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { examSubdir } from './exam-store.mjs';
import { createZip } from './zip-lite.mjs';

const SOURCE_LABEL = { manual: '人工', objective: '客观', ai: 'AI', none: '无' };

/** 比率 → 百分比文本（一位小数）。 */
function pct(value) {
    const n = Number(value) || 0;
    return `${(Math.round(n * 1000) / 10).toFixed(1)}%`;
}

/* ------------------------------ 表模型 ------------------------------ */

export function scoreModel(exam, results) {
    const qs = results.questions || [];
    const totalScore = Number(results.overview?.totalScore) || 0;
    const header = ['名次', '学号', '姓名', '座号', '状态', ...qs.map((q) => `第${q.no}题(${q.max})`), '总分', '满分', '得分率'];
    const rows = (results.students || []).map((student) => {
        const absent = student.status === 'absent';
        const cells = [
            absent ? '' : (student.rank ?? ''),
            student.studentNo ?? '',
            student.name ?? '',
            student.seatNo ?? '',
            absent ? '缺考' : '参考'
        ];
        for (const q of qs) {
            if (absent) { cells.push(''); continue; }
            const item = (student.items || []).find((it) => it.bankId === q.bankId);
            cells.push(item && item.verdict !== 'missing' ? (Number(item.score) || 0) : '');
        }
        if (absent) {
            cells.push('', totalScore, '');
        } else {
            const total = Number(student.total) || 0;
            cells.push(total, totalScore, pct(totalScore > 0 ? total / totalScore : 0));
        }
        return cells;
    });
    return { header, rows };
}

export function questionModel(exam, results) {
    const header = ['题号', '题型', '满分', '均分', '得分率', '难度', '区分度', '高频错因'];
    const rows = (results.questionsStats || []).map((q) => [
        q.no,
        q.type || '',
        Number(q.max) || 0,
        Number(q.avg) || 0,
        pct(q.rate),
        Number(q.difficulty) || 0,
        q.discrimination === null || q.discrimination === undefined ? '' : Number(q.discrimination),
        (q.topErrors || []).map((e) => `${e.tag}×${e.count}`).join('; ')
    ]);
    return { header, rows };
}

export function rawModel(exam, results) {
    const header = ['学号', '姓名', '题号', '小问', '判定', '得分', '小问满分', '来源', '待复核', '学生作答', '人工评语'];
    const rows = [];
    for (const student of results.students || []) {
        if (student.status === 'absent') continue;
        for (const item of student.items || []) {
            const subs = Array.isArray(item.subs) && item.subs.length > 0
                ? item.subs
                : [{ sub: '', verdict: item.verdict, score: item.score, max: item.max, studentAnswer: '' }];
            for (const sub of subs) {
                rows.push([
                    student.studentNo ?? '',
                    student.name ?? '',
                    item.no,
                    sub.sub ?? '',
                    sub.verdict ?? item.verdict ?? '',
                    Number(sub.score) || 0,
                    Number(sub.max) || 0,
                    SOURCE_LABEL[item.source] || item.source || '',
                    item.needsHuman ? '是' : '否',
                    String(sub.studentAnswer ?? '').slice(0, 200),
                    item.manual?.comment ?? ''
                ]);
            }
        }
    }
    return { header, rows };
}

function modelOf(exam, results, layout) {
    if (layout === 'question') return questionModel(exam, results);
    if (layout === 'raw') return rawModel(exam, results);
    return scoreModel(exam, results);
}

/* ------------------------------ CSV ------------------------------ */

function csvField(value) {
    if (value === null || value === undefined) return '';
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildCsvFromModel(model) {
    const lines = [model.header, ...model.rows].map((row) => row.map(csvField).join(','));
    return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function buildScoreCsv(exam, results, layout = 'score') {
    return buildCsvFromModel(modelOf(exam, results, layout));
}

/* ------------------------------ XLSX ------------------------------ */

function xmlEscape(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function colName(index) {
    let n = index + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

function sheetXml(model, widths) {
    const colDefs = (widths && widths.length > 0)
        ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
        : '';
    const rowXml = (row, rIdx, header) => {
        const cells = row.map((value, cIdx) => {
            const ref = `${colName(cIdx)}${rIdx}`;
            const style = header ? ' s="1"' : '';
            if (!header && typeof value === 'number' && Number.isFinite(value)) {
                return `<c r="${ref}"${style}><v>${value}</v></c>`;
            }
            const text = value === null || value === undefined ? '' : String(value);
            return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
        }).join('');
        return `<row r="${rIdx}">${cells}</row>`;
    };
    const rows = [rowXml(model.header, 1, true), ...model.rows.map((row, i) => rowXml(row, i + 2, false))].join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${colDefs}<sheetData>${rows}</sheetData></worksheet>`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

const WORKBOOK = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="成绩表" sheetId="1" r:id="rId1"/><sheet name="题目分析" sheetId="2" r:id="rId2"/><sheet name="原始明细" sheetId="3" r:id="rId3"/></sheets></workbook>`;

const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** 生成 XLSX 字节（3 个 sheet：成绩表 / 题目分析 / 原始明细）。 */
export async function buildXlsx(exam, results) {
    const qCount = (results.questions || []).length;
    const sheets = [
        { model: scoreModel(exam, results), widths: [6, 14, 12, 8, 8, ...Array.from({ length: qCount }, () => 10), 10, 8, 10] },
        { model: questionModel(exam, results), widths: [8, 12, 8, 8, 10, 8, 8, 28] },
        { model: rawModel(exam, results), widths: [14, 12, 8, 8, 10, 8, 10, 8, 8, 48, 28] }
    ];
    const tmpDir = examSubdir(exam.id, 'exports', `.tmp-xlsx-${randomUUID().replace(/-/g, '').slice(0, 8)}`);
    const dest = path.join(tmpDir, 'out.xlsx');
    try {
        fs.mkdirSync(path.join(tmpDir, '_rels'), { recursive: true });
        fs.mkdirSync(path.join(tmpDir, 'xl', '_rels'), { recursive: true });
        fs.mkdirSync(path.join(tmpDir, 'xl', 'worksheets'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, '[Content_Types].xml'), CONTENT_TYPES);
        fs.writeFileSync(path.join(tmpDir, '_rels', '.rels'), ROOT_RELS);
        fs.writeFileSync(path.join(tmpDir, 'xl', 'workbook.xml'), WORKBOOK);
        fs.writeFileSync(path.join(tmpDir, 'xl', '_rels', 'workbook.xml.rels'), WORKBOOK_RELS);
        fs.writeFileSync(path.join(tmpDir, 'xl', 'styles.xml'), STYLES);
        sheets.forEach((sheet, i) => {
            fs.writeFileSync(path.join(tmpDir, 'xl', 'worksheets', `sheet${i + 1}.xml`), sheetXml(sheet.model, sheet.widths));
        });
        await createZip(dest, tmpDir, ['[Content_Types].xml', '_rels', 'xl']);
        return fs.readFileSync(dest);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

/* ------------------------------ 文件名 ------------------------------ */

export function exportFileName(exam, format, now = new Date()) {
    const safe = String(exam?.title ?? '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
        .replace(/\s+/g, ' ').trim().slice(0, 60) || '考试';
    const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    return `${safe}-成绩表-${ymd}.${format}`;
}
